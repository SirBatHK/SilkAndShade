/*
 * Silk and Shade fabric swatch, ported from the Unity editor preview.
 * Based on csdjk/LcL-SilkAndShade (MIT, Copyright (c) 2026 Li ChangLong):
 *   Assets/Scripts/Stockings/SilkFabricPreview.cs, TearProfile.cs,
 *   StockingDamage.cs (Radial, U), HosieryCollection.cs (KnitPattern).
 * All arithmetic is done in 32-bit float (Math.fround) to match C# float.
 */
(function (root) {
  'use strict';
  const f = Math.fround;
  const SIZE = 512;
  const MPP = f(0.00025); // metres per pixel

  // ---- C#-like float helpers ----
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clamp01 = (v) => clamp(v, 0, 1);
  function smoothStep(from, to, t) { // Mathf.SmoothStep
    t = clamp01(t);
    t = f(f(f(-2 * t) * f(t * t)) + f(3 * f(t * t)));
    return f(f(to * t) + f(from * f(1 - t)));
  }
  function roundHalfEven(v) { // .NET Math.Round default (ToEven)
    const fl = Math.floor(v);
    const diff = v - fl;
    if (diff < 0.5) return fl;
    if (diff > 0.5) return fl + 1;
    return fl % 2 === 0 ? fl : fl + 1;
  }
  const roundToInt = (v) => roundHalfEven(v) | 0;
  const roundF = (v) => roundHalfEven(v);
  const lerp = (a, b, t) => f(a + f(f(b - a) * clamp01(t)));
  const sign = (v) => (v >= 0 ? 1 : -1); // Mathf.Sign
  const i32 = (v) => v | 0;

  // TearProfile.Random01
  function random01(x, seed) {
    let h = i32(Math.imul(x, 374761393) + Math.imul(seed, 668265263)) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
    return f(((h ^ (h >>> 16)) & 65535) / f(65535));
  }

  // StockingDamage.Radial / U
  function radial(p) {
    return [
      f(p[0] - f(sign(p[3]) * f(f(0.031) + f(f(0.047) * p[1])))),
      f(f(p[2] + f(0.013)) - f(f(0.05) * p[1])),
    ];
  }
  function stockingU(p) {
    const r = radial(p);
    return f(f(f(Math.atan2(r[0], r[1])) / f(2 * Math.PI)) + 0.5);
  }

  const KnitPattern = { Stars: 'Stars', Net: 'Net' };

  // ---- TearProfile ----
  function TearProfile(anchor, pull, strain, id, scale, pattern, noiseSeed) {
    scale = scale === undefined ? 1 : scale;
    pattern = pattern || KnitPattern.Stars;
    noiseSeed = noiseSeed || 0;
    const t = { pattern, point: anchor, seed: id };
    t.noiseSeed = noiseSeed === 0 ? id : noiseSeed;
    t.strength = clamp01(strain);
    const severity = smoothStep(0, 1, t.strength);
    const sq = f(f(pull[0] * pull[0]) + f(pull[1] * pull[1]));
    if (sq > f(0.00001)) {
      const m = f(Math.sqrt(sq));
      pull = [f(pull[0] / m), f(pull[1] / m)];
    } else pull = [0, 1];
    const horizontal = Math.abs(pull[0]), vertical = Math.abs(pull[1]);
    const size = Math.max(f(0.05), scale);
    t.phase = f(f(2 * f(Math.PI)) * random01(11, t.noiseSeed));
    const rad = radial(anchor);
    const mag = f(Math.sqrt(f(f(rad[0] * rad[0]) + f(rad[1] * rad[1]))));
    t.circumference = f(f(2 * f(Math.PI)) * clamp(mag, f(0.029), f(0.095)));

    t.openingWidth = clamp(
      f(f(f(f(f(1.2) * size) * f(f(0.0042) + f(f(0.0215) * severity))) * f(f(0.62) + f(f(0.6) * horizontal))) *
        f(f(0.84) + f(f(0.32) * random01(23, t.noiseSeed)))),
      f(0.014), f(0.032));
    const length = Math.max(f(0.028),
      f(f(f(f(f(1.15) * size) * f(f(0.013) + f(f(0.027) * severity))) * f(f(0.87) + f(f(0.4) * vertical))) *
        f(f(0.84) + f(f(0.3) * random01(37, t.noiseSeed)))));
    const lead = vertical > f(0.28) ? sign(pull[1]) : (random01(41, t.noiseSeed) < 0.5 ? -1 : 1);
    const imbalance = f(lead * f(f(0.18) + f(f(0.24) * random01(43, t.noiseSeed))));
    const longest = f(length * f(1 + Math.abs(imbalance)));
    const fit = Math.min(1, f(f(0.052) / longest));
    t.upperHeight = f(f(length * f(1 + imbalance)) * fit);
    t.lowerHeight = f(f(length * f(1 - imbalance)) * fit);
    t.height = Math.max(t.upperHeight, t.lowerHeight);

    const diagonal = f(f(2 * horizontal) * vertical);
    t.lean = f(f(f(f(0.12) + f(f(0.38) * diagonal)) * pull[0]) * (pull[1] < 0 ? -1 : 1)) +
      f(f(0.1) * f(random01(53, t.noiseSeed) - 0.5));
    t.lean = f(t.lean);
    t.curve = f(f(0.56) * f(random01(59, t.noiseSeed) - 0.5));
    t.twist = f(f(0.66) * f(random01(61, t.noiseSeed) - 0.5));
    t.centerLimit = Math.min(f(0.016),
      f(f(Math.abs(t.lean) * t.height) +
        f(t.openingWidth * f(f(Math.abs(t.curve) + f(f(0.385) * Math.abs(t.twist))) + f(0.26)))));
    t.width = f(f(f(f(1.35) * t.openingWidth) + t.centerLimit) +
      (pattern === KnitPattern.Net ? f(t.circumference / 48) : 0));

    t.leftShoulder = f(f(-0.34) + f(f(0.68) * random01(67, t.noiseSeed)));
    t.rightShoulder = f(f(-0.34) + f(f(0.68) * random01(71, t.noiseSeed)));
    t.upperSharpness = f(f(0.58) + f(f(0.86) * random01(73, t.noiseSeed)));
    t.lowerSharpness = f(f(0.58) + f(f(0.86) * random01(79, t.noiseSeed)));
    t.sideBias = f(f(f(0.12) * pull[0]) + f(f(0.22) * f(random01(83, t.noiseSeed) - 0.5)));
    t.roughness = f(f(0.15) + f(f(0.28) * severity));
    t.runScale = f(f(f(0.14) + f(f(0.86) * severity)) * Math.min(f(1.14), f(f(0.8) + f(f(0.2) * size))));
    t.runBias = f(f(f(0.12) * pull[1]) + f(f(0.3) * f(random01(89, t.noiseSeed) - 0.5)));
    t.originNoise = noise(t, t.phase, 17);
    t.originFine = noise(t, t.phase, 39);
    return t;
  }

  function noise(t, tt, salt) {
    const k = Math.floor(tt);
    const key = i32(t.noiseSeed + salt);
    return f(f(lerp(random01(k, key), random01(k + 1, key), smoothStep(0, 1, f(tt - k))) * 2) - 1);
  }

  const tipHeight = (t, s) => (s < 0 ? t.lowerHeight : t.upperHeight);

  function center(t, y) {
    const v = clamp(f(y / tipHeight(t, y < 0 ? -1 : 1)), -1, 1);
    const bend = f(f(f(t.curve * f(v * v)) + f(f(t.twist * v) * f(1 - f(v * v)))) +
      f(f(0.095) * f(noise(t, f(f(v * f(3.1)) + t.phase), 17) - t.originNoise))) +
      f(f(0.035) * f(noise(t, f(f(v * f(8.7)) + t.phase), 39) - t.originFine));
    const localY = f(v * tipHeight(t, y < 0 ? -1 : 1));
    return clamp(f(f(t.lean * localY) + f(t.openingWidth * f(bend))), -t.centerLimit, t.centerLimit);
  }

  function halfWidth(t, y, side) {
    const tip = tipHeight(t, y < 0 ? -1 : 1);
    if (Math.abs(y) >= tip) return 0;
    const v = f(y / tip);
    const shoulder = side < 0 ? t.leftShoulder : t.rightShoulder;
    const distance = v < shoulder ? f(f(shoulder - v) / f(1 + shoulder)) : f(f(v - shoulder) / f(1 - shoulder));
    const sharpness = f(f((v < shoulder ? t.lowerSharpness : t.upperSharpness) + f(f(0.1) * side)) +
      f(f(0.16) * f(1 - t.strength)));
    const cap = f(Math.pow(Math.max(0, f(1 - distance)), sharpness));
    const lobes = f(f(f(f(0.94) + f(f(0.32) * noise(t, f(f(v * f(2.7)) + t.phase), side * 23 + 101))) +
      f(f(0.17) * noise(t, f(f(v * f(6.3)) + t.phase), side * 41 + 151))) * f(1 + f(side * t.sideBias)));
    const bites = f(t.roughness * Math.max(0, noise(t, f(f(v * f(10.7)) + t.phase), side * 59 + 211)));
    const stitches = f(f(f(0.1) * noise(t, f(f(y * 380) + t.phase), side * 13 + 263)) +
      f(f(0.045) * noise(t, f(f(y * 810) + t.phase), side * 67 + 307)));
    const span = f(f(t.openingWidth * cap) * clamp(f(f(lobes - bites) + stitches), f(0.12), f(1.35)));
    if (t.pattern !== KnitPattern.Net || span <= 0) return span;

    const c = center(t, y);
    const u = f(f(stockingU(t.point) + f(f(c + f(side * span)) / t.circumference)) * 24);
    const row = f(f(t.point[1] + y) * 64);
    const a = f(roundF(f(u + row)) - row);
    const b = f(roundF(f(u - row)) + row);
    const strand = Math.abs(f(a - u)) < Math.abs(f(b - u)) ? a : b;
    return Math.max(0, f(span + f(f(f(side * f(strand - u)) * t.circumference) / 24)));
  }

  // ---- SilkFabricPreview swatch ----
  let fabric = null;
  function createSwatch() {
    fabric = new Uint8ClampedArray(SIZE * SIZE * 4);
    const H = SIZE / 2;
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const u = Math.abs(x - H), v = Math.abs(y - H);
        let light = ((x + y) % 6 === 0 ? 10 : 0) + ((x - y) % 6 === 0 ? 7 : 0);
        if (u % 40 === 0 || v % 40 === 0) light += u === 0 || v === 0 ? 25 : 12;
        const i = (y * SIZE + x) * 4;
        fabric[i] = 65 + light; fabric[i + 1] = 57 + light; fabric[i + 2] = 99 + light; fabric[i + 3] = 255;
      }
  }

  // Returns { pixels (RGBA, row 0 = bottom like Unity), dimensions, tear }
  function renderSwatch(opts) {
    const seed = i32(opts.seed | 0);
    const strength = f(opts.strength), angle = f(opts.angle), net = !!opts.net;
    if (!fabric) createSwatch();
    const pixels = new Uint8ClampedArray(fabric);
    const rad = f(angle * f(Math.PI / 180));
    const direction = [f(Math.cos(rad)), f(Math.sin(rad))];
    const tear = TearProfile([f(0.055), 0.5, f(0.072), 1], direction, strength, seed, 1,
      net ? KnitPattern.Net : KnitPattern.Stars);
    const bottom = -tipHeight(tear, -1), top = tipHeight(tear, 1);
    let maxSpan = 0;
    const H = SIZE / 2;
    for (let row = 0; row < SIZE; row++) {
      const y = f(f(row - H) * MPP);
      if (y < bottom || y > top) continue;
      const c = center(tear, y);
      const left = f(c - halfWidth(tear, y, -1));
      const right = f(c + halfWidth(tear, y, 1));
      maxSpan = Math.max(maxSpan, f(right - left));
      const start = clamp(roundToInt(f(left / MPP)) + H, 0, SIZE - 1);
      const end = clamp(roundToInt(f(right / MPP)) + H, 0, SIZE - 1);
      for (let col = start; col <= end; col++) {
        const rim = col - start < 2 || end - col < 2;
        const i = (row * SIZE + col) * 4;
        pixels[i] = rim ? 255 : 22; pixels[i + 1] = rim ? 213 : 19; pixels[i + 2] = rim ? 156 : 37; pixels[i + 3] = 255;
      }
    }
    const dimensions = {
      maxWidthMm: f(maxSpan * 1000),
      heightMm: f(f(top - bottom) * 1000),
    };
    return { pixels, dimensions, tear };
  }

  const api = { SIZE, renderSwatch, random01, TearProfile, KnitPattern };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SilkFabric = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
