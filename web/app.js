(function () {
  'use strict';
  const F = window.SilkFabric;
  const SIZE = F.SIZE;
  const $ = (id) => document.getElementById(id);
  const canvas = $('swatch'), ctx = canvas.getContext('2d');
  const ui = {
    seed: $('seed'), next: $('next'), random: $('random'),
    strength: $('strength'), strengthOut: $('strengthOut'),
    angle: $('angle'), angleOut: $('angleOut'),
    net: $('net'), dims: $('dims'), save: $('save'), hint: $('dragHint'),
  };
  const state = { seed: 42, strength: 0.72, angle: 25, net: false };
  const image = ctx.createImageData(SIZE, SIZE);
  let last = null;

  const clampI32 = (v) => v | 0;
  function normAngle(a) { // keep within [-180, 180]
    while (a > 180) a -= 360;
    while (a < -180) a += 360;
    return a;
  }

  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.has('seed')) { const v = parseInt(p.get('seed'), 10); if (Number.isFinite(v)) state.seed = clampI32(v); }
    if (p.has('strength')) { const v = parseFloat(p.get('strength')); if (Number.isFinite(v)) state.strength = Math.min(1, Math.max(0, v)); }
    if (p.has('angle')) { const v = parseFloat(p.get('angle')); if (Number.isFinite(v)) state.angle = Math.min(180, Math.max(-180, v)); }
    if (p.has('net')) state.net = /^(1|true)$/i.test(p.get('net'));
  }
  function writeHash() {
    const h = `#seed=${state.seed}&strength=${state.strength.toFixed(2)}&angle=${state.angle}&net=${state.net ? 1 : 0}`;
    try { history.replaceState(null, '', h); } catch (e) { /* file:// or sandboxed */ }
  }

  function syncControls() {
    ui.seed.value = String(state.seed);
    ui.strength.value = String(state.strength);
    ui.strengthOut.textContent = state.strength.toFixed(2);
    ui.angle.value = String(Math.round(state.angle));
    ui.angleOut.textContent = `${Math.round(state.angle)}°`;
    ui.net.checked = state.net;
  }

  function render() {
    last = F.renderSwatch(state);
    // Unity textures store row 0 at the bottom; canvas row 0 is the top.
    const src = last.pixels, dst = image.data, stride = SIZE * 4;
    for (let row = 0; row < SIZE; row++) {
      dst.set(src.subarray(row * stride, row * stride + stride), (SIZE - 1 - row) * stride);
    }
    ctx.putImageData(image, 0, 0);
    const d = last.dimensions;
    ui.dims.textContent = `最大闊度 ${d.maxWidthMm.toFixed(1)} mm    /    高度 ${d.heightMm.toFixed(1)} mm`;
    syncControls();
    writeHash();
    document.documentElement.dataset.rendered = '1';
  }

  let queued = false;
  function schedule() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; render(); });
  }

  ui.seed.addEventListener('input', () => {
    const v = parseInt(ui.seed.value, 10);
    if (Number.isFinite(v)) { state.seed = clampI32(v); schedule(); }
  });
  ui.seed.addEventListener('change', () => { ui.seed.value = String(state.seed); });
  ui.next.addEventListener('click', () => { state.seed = clampI32(state.seed + 1); render(); });
  ui.random.addEventListener('click', () => { state.seed = clampI32(Math.floor(Math.random() * 100000)); render(); });
  ui.strength.addEventListener('input', () => { state.strength = parseFloat(ui.strength.value); schedule(); });
  ui.angle.addEventListener('input', () => { state.angle = parseFloat(ui.angle.value); schedule(); });
  ui.net.addEventListener('change', () => { state.net = ui.net.checked; render(); });
  document.querySelectorAll('.chip[data-seed]').forEach((b) => b.addEventListener('click', () => {
    state.seed = parseInt(b.dataset.seed, 10); state.strength = 0.72; state.angle = 25; state.net = false; render();
  }));
  ui.save.addEventListener('click', () => {
    const a = document.createElement('a');
    a.download = `fabric-${state.seed}${state.net ? '-net' : ''}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  });

  // Drag on the canvas to set the pull direction (0° right, 90° up).
  let dragging = false;
  function pointerAngle(e) {
    const r = canvas.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = (r.top + r.height / 2) - e.clientY; // screen y grows downward
    if (Math.hypot(dx, dy) < 6) return null;
    return Math.round(normAngle(Math.atan2(dy, dx) * 180 / Math.PI));
  }
  function onDrag(e) {
    const a = pointerAngle(e);
    if (a === null) return;
    state.angle = a;
    ui.hint.hidden = false;
    ui.hint.textContent = `${a}°`;
    schedule();
  }
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    canvas.setPointerCapture(e.pointerId);
    onDrag(e);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', (e) => { if (dragging) onDrag(e); });
  const endDrag = () => { dragging = false; setTimeout(() => { ui.hint.hidden = true; }, 600); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  window.addEventListener('hashchange', () => { readHash(); render(); });

  readHash();
  render();
  window.SilkFabricApp = { state, getLast: () => last };
})();
