/**
 * Silk and Shade — character viewer (first web version)
 * Tear silhouette from web/fabric.js (TearProfile), stamped into the albedo at hit UVs.
 * Based on csdjk/LcL-SilkAndShade (MIT, © 2026 Li ChangLong).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';

const canvas = document.getElementById('viewport');
const loadingEl = document.getElementById('loading');
const loadBar = document.getElementById('loadBar');
const hintEl = document.getElementById('hint');
const strengthInput = document.getElementById('strength');
const strengthOut = document.getElementById('strengthOut');
const scaleInput = document.getElementById('scale');
const scaleOut = document.getElementById('scaleOut');
const modeBtn = document.getElementById('mode');
const toggleShirt = document.getElementById('toggleShirt');
const toggleSkirt = document.getElementById('toggleSkirt');

const BG = 0xe8e6e1;
// World-space stocking band after Tripo + Root bone (feet ~0, hip ~0.58)
const STOCKING_Y_MIN = 0.05;
const STOCKING_Y_MAX = 0.55;
const MIN_DRAG_PX = 10;

const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(BG);

const camera = new THREE.PerspectiveCamera(32, 1, 0.05, 50);
// Model faces +X after Tripo Root bone orientation
camera.position.set(2.35, 0.52, 0.02);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0.02, 0.48, 0);
controls.minDistance = 0.7;
controls.maxDistance = 5;
controls.maxPolarAngle = Math.PI * 0.92;
controls.update();

const hemi = new THREE.HemisphereLight(0xffffff, 0xd4cfc4, 1.05);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xfff6ea, 1.4);
key.position.set(2.4, 3.0, 1.2);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.near = 0.5;
key.shadow.camera.far = 14;
key.shadow.camera.left = -2;
key.shadow.camera.right = 2;
key.shadow.camera.top = 2.5;
key.shadow.camera.bottom = -1;
key.shadow.bias = -0.00015;
scene.add(key);
const fill = new THREE.DirectionalLight(0xdde7ff, 0.5);
fill.position.set(-1.5, 1.6, -2.0);
scene.add(fill);
const rim = new THREE.DirectionalLight(0xffffff, 0.4);
rim.position.set(-2.2, 1.8, 0.5);
scene.add(rim);

const ground = new THREE.Mesh(
  new THREE.CircleGeometry(1.6, 64),
  new THREE.MeshStandardMaterial({ color: 0xe2dfd8, roughness: 0.92, metalness: 0 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const shadowCatcher = new THREE.Mesh(
  new THREE.CircleGeometry(0.55, 48),
  new THREE.ShadowMaterial({ opacity: 0.22 }),
);
shadowCatcher.rotation.x = -Math.PI / 2;
shadowCatcher.position.y = 0.001;
shadowCatcher.receiveShadow = true;
scene.add(shadowCatcher);

let characterRoot = null;
let bodyMesh = null;
let albedoCanvas = null;
let albedoCtx = null;
let albedoTexture = null;
let albedoBackup = null; // ImageData snapshot of clean albedo
let legUvMask = null; // Uint8Array w*h, 1 = stocking/leg texel
const tearHistory = []; // ImageData snapshots for undo
const decalMeshes = []; // world-space tear decals (visible on tiny UV islands)
let clothingParts = null; // { shirtFaces, skirtFaces, ... materials, hipFill }
let removeShirt = false;
let removeSkirt = false;
const MAT_ORIG = 0;
const MAT_SKIN = 1;
const MAT_HIDE = 2;
let seedCounter = 100;
let tearMode = false;
let dragging = false;
let dragStart = null;

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// Skin joint indices from this GLB's skins[0].joints order
const THIGH_CALF_JOINTS = new Set([
  3, 4, 7, 8, 9, 10, // L_Thigh, L_Calf, L_CalfTwist*, L_ThighTwist*
  11, 12, 13, 14, 17, 18, // R_Thigh, R_ThighTwist*, R_Calf, R_CalfTwist*
]);
const FOOT_JOINTS = new Set([5, 6, 15, 16]); // feet/toes — height band only, not primary tear targets
const ARM_JOINTS = new Set([
  25, 26, 27, 28, 29, 30, 31, 32, // L arm
  33, 34, 35, 36, 37, 38, 39, 40, // R arm
]);
const LEG_JOINTS = new Set([...THIGH_CALF_JOINTS, ...FOOT_JOINTS]);

function resize() {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

function setHint(text) {
  if (!text) { hintEl.hidden = true; hintEl.textContent = ''; return; }
  hintEl.hidden = false;
  hintEl.textContent = text;
}

function ndcFromEvent(ev) {
  const rect = canvas.getBoundingClientRect();
  const cx = 'clientX' in ev ? ev.clientX : ev.touches[0].clientX;
  const cy = 'clientY' in ev ? ev.clientY : ev.touches[0].clientY;
  const x = (cx - rect.left) / rect.width;
  const y = (cy - rect.top) / rect.height;
  pointer.x = x * 2 - 1;
  pointer.y = -(y * 2 - 1);
  return { sx: x * rect.width, sy: y * rect.height };
}

function vertexLegWeight(vi) {
  const ji = bodyMesh.geometry.attributes.skinIndex;
  const wi = bodyMesh.geometry.attributes.skinWeight;
  if (!ji || !wi) return 0;
  let wLeg = 0, wArm = 0, wThighCalf = 0;
  for (let k = 0; k < 4; k++) {
    const j = (k === 0 ? ji.getX(vi) : k === 1 ? ji.getY(vi) : k === 2 ? ji.getZ(vi) : ji.getW(vi)) | 0;
    const w = k === 0 ? wi.getX(vi) : k === 1 ? wi.getY(vi) : k === 2 ? wi.getZ(vi) : wi.getW(vi);
    if (LEG_JOINTS.has(j)) wLeg += w;
    if (THIGH_CALF_JOINTS.has(j)) wThighCalf += w;
    if (ARM_JOINTS.has(j)) wArm += w;
  }
  return { wLeg, wArm, wThighCalf };
}

function faceIsStocking(face) {
  if (!bodyMesh || !face || !bodyMesh.geometry) return false;
  const idx = [face.a, face.b, face.c];
  let ok = 0;
  for (const v of idx) {
    const { wThighCalf, wArm } = vertexLegWeight(v);
    // Must be mostly thigh/calf, and not arm
    if (wThighCalf > 0.45 && wArm < 0.2) ok++;
  }
  return ok >= 2;
}

/** World-space Y after skinning — use raycast hit.point.y (already skinned). */
function inStockingHeight(worldY) {
  return worldY >= STOCKING_Y_MIN && worldY <= STOCKING_Y_MAX;
}

function sampleAlbedo(uv) {
  if (!albedoCtx || !albedoCanvas) return null;
  const x = Math.max(0, Math.min(albedoCanvas.width - 1, Math.floor(uv.x * albedoCanvas.width)));
  const y = Math.max(0, Math.min(albedoCanvas.height - 1, Math.floor((1 - uv.y) * albedoCanvas.height)));
  const d = albedoCtx.getImageData(x, y, 1, 1).data;
  return { r: d[0], g: d[1], b: d[2] };
}

/** Nude sheer stockings / skin: reject white shirt, red plaid, hair, shoes. */
function isStockingTexel(rgb) {
  if (!rgb) return false;
  const { r, g, b } = rgb;
  // Red plaid (high R vs G/B, or saturated red)
  if (r > 100 && r > g + 25 && r > b + 25) return false;
  if (r > 140 && g < 90 && b < 90) return false;
  // Near-white shirt / highlights
  if (r > 190 && g > 190 && b > 190) return false;
  // Dark hair / shoes / black
  if (r < 50 && g < 50 && b < 50) return false;
  // Green-ish plaid flecks
  if (g > r + 20 && g > b + 10) return false;
  // Nude / beige / soft peach stocking
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const warm = r >= g - 8 && r >= b - 5;
  const chroma = max - min;
  return warm && max > 90 && min > 55 && chroma < 75 && g > 70 && b > 60;
}

/** Majority of a small UV neighbourhood must look like stocking. */
function isStockingUv(uv) {
  if (!albedoCtx || !albedoCanvas) return false;
  const w = albedoCanvas.width, h = albedoCanvas.height;
  let ok = 0, n = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const x = Math.max(0, Math.min(w - 1, Math.floor(uv.x * w) + dx));
      const y = Math.max(0, Math.min(h - 1, Math.floor((1 - uv.y) * h) + dy));
      const d = albedoCtx.getImageData(x, y, 1, 1).data;
      n++;
      if (isStockingTexel({ r: d[0], g: d[1], b: d[2] })) ok++;
    }
  }
  return ok >= Math.ceil(n * 0.7);
}

function pickStocking(ev) {
  if (!bodyMesh) return null;
  ndcFromEvent(ev);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObject(bodyMesh, true);
  if (!hits.length) return null;
  const hit = hits[0];
  // hit.point is in world space after skinned raycast
  if (!inStockingHeight(hit.point.y)) return null;
  if (!hit.uv) return null;
  if (!hit.face || !faceIsStocking(hit.face)) return null;
  // Reject if UV is outside the precomputed leg mask
  if (legUvMask && albedoCanvas) {
    const mx = Math.max(0, Math.min(albedoCanvas.width - 1, Math.floor(hit.uv.x * albedoCanvas.width)));
    const my = Math.max(0, Math.min(albedoCanvas.height - 1, Math.floor((1 - hit.uv.y) * albedoCanvas.height)));
    if (!legUvMask[my * albedoCanvas.width + mx]) return null;
  }
  if (!isStockingUv(hit.uv)) return null;
  const rgb = sampleAlbedo(hit.uv);
  const normal = hit.face
    ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
    : new THREE.Vector3(1, 0, 0);
  return {
    point: hit.point.clone(),
    uv: hit.uv.clone(),
    normal,
    face: hit.face,
    y: hit.point.y,
    rgb,
  };
}

/** Build binary mask of atlas texels owned by thigh/calf-weighted vertices (dilated). */
function buildLegUvMask() {
  if (!bodyMesh || !albedoCanvas) return;
  const w = albedoCanvas.width;
  const h = albedoCanvas.height;
  const mask = new Uint8Array(w * h);
  const geo = bodyMesh.geometry;
  const uv = geo.attributes.uv;
  const index = geo.index;
  const mark = (u, v) => {
    const x = Math.max(0, Math.min(w - 1, Math.round(u * (w - 1))));
    const y = Math.max(0, Math.min(h - 1, Math.round((1 - v) * (h - 1))));
    mask[y * w + x] = 1;
  };
  const triOk = (a, b, c) => {
    const wa = vertexLegWeight(a), wb = vertexLegWeight(b), wc = vertexLegWeight(c);
    const thigh = (wa.wThighCalf > 0.4) + (wb.wThighCalf > 0.4) + (wc.wThighCalf > 0.4);
    const arm = (wa.wArm > 0.25) + (wb.wArm > 0.25) + (wc.wArm > 0.25);
    return thigh >= 2 && arm === 0;
  };
  const paintTri = (a, b, c) => {
    if (!triOk(a, b, c)) return;
    // rasterize UV triangle coarsely
    const uvs = [
      [uv.getX(a), uv.getY(a)],
      [uv.getX(b), uv.getY(b)],
      [uv.getX(c), uv.getY(c)],
    ];
    const u0 = Math.min(uvs[0][0], uvs[1][0], uvs[2][0]);
    const u1 = Math.max(uvs[0][0], uvs[1][0], uvs[2][0]);
    const v0 = Math.min(uvs[0][1], uvs[1][1], uvs[2][1]);
    const v1 = Math.max(uvs[0][1], uvs[1][1], uvs[2][1]);
    const stepsU = Math.max(2, Math.ceil((u1 - u0) * w));
    const stepsV = Math.max(2, Math.ceil((v1 - v0) * h));
    for (let i = 0; i <= stepsU; i++) {
      for (let j = 0; j <= stepsV; j++) {
        const su = i / stepsU, sv = j / stepsV;
        // barycentric-ish cover via edges + interior samples
        const u = u0 + (u1 - u0) * su;
        const v = v0 + (v1 - v0) * sv;
        mark(u, v);
      }
    }
    for (const [u, v] of uvs) mark(u, v);
  };
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      paintTri(index.getX(i), index.getX(i + 1), index.getX(i + 2));
    }
  } else {
    for (let i = 0; i < uv.count; i += 3) paintTri(i, i + 1, i + 2);
  }
  // Dilate a few pixels so stamps near island edges still clip to legs
  const dilate = 3;
  const copy = mask.slice();
  for (let y = dilate; y < h - dilate; y++) {
    for (let x = dilate; x < w - dilate; x++) {
      if (!copy[y * w + x]) continue;
      for (let dy = -dilate; dy <= dilate; dy++) {
        for (let dx = -dilate; dx <= dilate; dx++) {
          mask[(y + dy) * w + (x + dx)] = 1;
        }
      }
    }
  }
  legUvMask = mask;
  console.info('[SilkAndShade] leg UV mask texels', mask.reduce((a, b) => a + b, 0));
}

/** Build a tear stamp: opaque dark hole + light rim (matches fabric preview look). */
function makeTearStamp(strength, angleDeg, scale, seed) {
  const SF = window.SilkFabric;
  const swatch = SF.renderSwatch({ seed: seed | 0, strength, angle: angleDeg, net: false });
  const size = SF.SIZE;
  const src = swatch.pixels; // row 0 = bottom
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const img = ctx.createImageData(size, size);
  // Fabric preview: hole ~ (22,19,37), rim ~ (255,213,156). Use high-contrast opaque fill.
  for (let row = 0; row < size; row++) {
    const srcRow = size - 1 - row;
    for (let col = 0; col < size; col++) {
      const si = (srcRow * size + col) * 4;
      const di = (row * size + col) * 4;
      const r = src[si], g = src[si + 1], b = src[si + 2];
      // Purple fabric background is ~65,57,99 — anything else in the tear band is hole/rim
      const isFabric = r > 55 && r < 110 && g > 45 && g < 100 && b > 85;
      const isRim = r > 180 && g > 140;
      const isHole = !isFabric && (r < 80 || (r < 120 && g < 100 && b < 120));
      if (isRim && !isFabric) {
        // Gold/cream rim like the fabric preview swatch
        img.data[di] = 255; img.data[di + 1] = 213; img.data[di + 2] = 120; img.data[di + 3] = 255;
      } else if (isHole && !isFabric) {
        // Near-black opening (reads as a hole on nude stockings)
        img.data[di] = 12; img.data[di + 1] = 8; img.data[di + 2] = 16; img.data[di + 3] = 255;
      } else {
        img.data[di] = 0; img.data[di + 1] = 0; img.data[di + 2] = 0; img.data[di + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: c, dimensions: swatch.dimensions };
}


/**
 * Apply a visible tear at a stocking hit.
 * Uses a world-space DecalGeometry because Tripo UV islands for legs are tiny (~20px),
 * so albedo stamping alone is almost invisible on-screen.
 * `hit` may be a UV-only call from tests; prefer passing {point, normal, uv}.
 */
function stampTearAtUv(uvOrHit, strength, angleDeg, scale, maybeNormal) {
  let uv = uvOrHit;
  let point = null;
  let normal = null;
  if (uvOrHit && uvOrHit.isVector2) {
    uv = uvOrHit;
  } else if (uvOrHit && uvOrHit.uv) {
    uv = uvOrHit.uv;
    point = uvOrHit.point;
    normal = uvOrHit.normal;
  }
  if (!bodyMesh || !window.SilkFabric) return false;

  const seed = (seedCounter++ * 97 + 13) | 0;
  const { canvas: stamp } = makeTearStamp(strength, angleDeg, scale, seed);
  const tex = new THREE.CanvasTexture(stamp);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;

  // Resolve world point/normal if missing: ray toward UV is hard; use last pick or mesh sample
  if (!point || !normal) {
    // Find a skinned vertex near this UV on thigh/calf
    const geo = bodyMesh.geometry;
    const uva = geo.attributes.uv;
    const pos = geo.attributes.position;
    const nrm = geo.attributes.normal;
    let best = -1, bestD = 1e9;
    for (let i = 0; i < uva.count; i += 3) {
      const { wThighCalf, wArm } = vertexLegWeight(i);
      if (wThighCalf < 0.45 || wArm > 0.2) continue;
      const du = uva.getX(i) - uv.x;
      const dv = uva.getY(i) - uv.y;
      const d = du * du + dv * dv;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) return false;
    point = new THREE.Vector3(pos.getX(best), pos.getY(best), pos.getZ(best)).applyMatrix4(bodyMesh.matrixWorld);
    normal = new THREE.Vector3(nrm.getX(best), nrm.getY(best), nrm.getZ(best)).transformDirection(bodyMesh.matrixWorld).normalize();
  }

  // Orient decal: Z along surface normal, Y along pull direction projected on tangent plane
  const n = normal.clone().normalize();
  // Prefer outward normal toward camera (+X)
  if (n.x < 0) n.negate();
  const rad = (angleDeg * Math.PI) / 180;
  let up = new THREE.Vector3(0, 1, 0);
  let tangent = new THREE.Vector3().crossVectors(up, n);
  if (tangent.lengthSq() < 1e-6) tangent.set(0, 0, 1);
  tangent.normalize();
  const bitangent = new THREE.Vector3().crossVectors(n, tangent).normalize();
  const pull = tangent.clone().multiplyScalar(Math.cos(rad)).add(bitangent.clone().multiplyScalar(Math.sin(rad))).normalize();
  const yAxis = pull;
  const xAxis = new THREE.Vector3().crossVectors(yAxis, n).normalize();
  const zAxis = n;
  const basis = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  const orientation = new THREE.Euler().setFromRotationMatrix(basis);

  // World size — clearly readable on the thigh
  const size = new THREE.Vector3(0.08 * scale, 0.12 * scale, 0.06);

  bodyMesh.updateMatrixWorld(true);
  let geometry;
  try {
    geometry = new DecalGeometry(bodyMesh, point.clone(), orientation, size);
  } catch (err) {
    console.warn('DecalGeometry failed', err);
    tex.dispose();
    return false;
  }
  if (!geometry.attributes.position || geometry.attributes.position.count < 3) {
    geometry.dispose();
    tex.dispose();
    return false;
  }

  const material = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.renderOrder = 10;
  scene.add(mesh);
  decalMeshes.push({ mesh, geometry, material, texture: tex });

  // Also try a small albedo stamp for persistence when orbiting (best-effort)
  if (uv && albedoCtx) {
    tearHistory.push(albedoCtx.getImageData(0, 0, albedoCanvas.width, albedoCanvas.height));
    if (tearHistory.length > 20) tearHistory.shift();
  } else {
    tearHistory.push(null); // undo still pops decal
  }

  console.info('[SilkAndShade] decal tear at', point.toArray(), 'tris', geometry.attributes.position.count / 3);
  return true;
}

function clearDecals() {
  while (decalMeshes.length) {
    const d = decalMeshes.pop();
    scene.remove(d.mesh);
    d.geometry.dispose();
    d.material.dispose();
    d.texture.dispose();
  }
}

function clearTears() {
  clearDecals();
  if (albedoCtx && albedoBackup) {
    albedoCtx.putImageData(albedoBackup, 0, 0);
    albedoTexture.needsUpdate = true;
  }
  tearHistory.length = 0;
}

function undoTear() {
  if (decalMeshes.length) {
    const d = decalMeshes.pop();
    scene.remove(d.mesh);
    d.geometry.dispose();
    d.material.dispose();
    d.texture.dispose();
  }
  if (!tearHistory.length) return;
  const prev = tearHistory.pop();
  if (prev && albedoCtx) {
    albedoCtx.putImageData(prev, 0, 0);
    albedoTexture.needsUpdate = true;
  }
}

function setTearMode(on) {
  tearMode = on;
  modeBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
  modeBtn.textContent = on ? '撕破模式 · 開' : '撕破模式';
  canvas.classList.toggle('tearing', on);
  setHint(on ? '喺絲襪位置撳住拖動，鬆手就撕開' : '');
}

function onPointerDown(ev) {
  if (!tearMode || !bodyMesh) return;
  if (ev.button !== undefined && ev.button !== 0) return;
  const hit = pickStocking(ev);
  if (!hit) {
    setHint('喺大腿／小腿絲襪範圍先可以撕');
    return;
  }
  const pos = ndcFromEvent(ev);
  dragging = true;
  dragStart = { x: pos.sx, y: pos.sy, hit, angle: 90 };
  controls.enabled = false;
  canvas.classList.add('dragging');
  setHint('拖動設定拉力方向…');
  ev.preventDefault();
}

function onPointerMove(ev) {
  if (!dragging || !dragStart) return;
  const pos = ndcFromEvent(ev);
  const dx = pos.sx - dragStart.x;
  const dy = -(pos.sy - dragStart.y);
  if (Math.hypot(dx, dy) >= MIN_DRAG_PX) {
    dragStart.angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    setHint(`拉力角度 ${Math.round(dragStart.angle)}°`);
  }
  ev.preventDefault();
}

function onPointerUp(ev) {
  if (!dragging || !dragStart) return;
  const pos = ndcFromEvent(ev);
  const dx = pos.sx - dragStart.x;
  const dy = -(pos.sy - dragStart.y);
  let angle = dragStart.angle;
  if (Math.hypot(dx, dy) >= MIN_DRAG_PX) angle = (Math.atan2(dy, dx) * 180) / Math.PI;
  const strength = parseFloat(strengthInput.value);
  const scale = parseFloat(scaleInput.value);
  const hit = dragStart.hit;
  // Recompute normal at hit for decal
  const ok = stampTearAtUv({
    uv: hit.uv,
    point: hit.point,
    normal: hit.normal || new THREE.Vector3(1, 0, 0),
  }, strength, angle, scale);
  setHint(ok ? '已加上破口。可以繼續拖，或者撳「清除全部」。' : '寫入破口失敗');
  dragging = false;
  dragStart = null;
  canvas.classList.remove('dragging');
  controls.enabled = true;
  ev.preventDefault();
}

function onPointerCancel() {
  dragging = false;
  dragStart = null;
  canvas.classList.remove('dragging');
  controls.enabled = true;
}

canvas.addEventListener('pointerdown', onPointerDown);
canvas.addEventListener('pointermove', onPointerMove);
canvas.addEventListener('pointerup', onPointerUp);
canvas.addEventListener('pointercancel', onPointerCancel);
canvas.addEventListener('pointerleave', () => { if (dragging) onPointerCancel(); });

strengthInput.addEventListener('input', () => {
  strengthOut.textContent = parseFloat(strengthInput.value).toFixed(2);
});
scaleInput.addEventListener('input', () => {
  scaleOut.textContent = parseFloat(scaleInput.value).toFixed(2);
});
modeBtn.addEventListener('click', () => setTearMode(!tearMode));
if (toggleShirt) {
  toggleShirt.addEventListener('change', () => {
    removeShirt = !!toggleShirt.checked;
    applyClothingState();
    setHint(removeShirt ? '已除去衫（上身輪廓）' : '已着返衫');
  });
}
if (toggleSkirt) {
  toggleSkirt.addEventListener('change', () => {
    removeSkirt = !!toggleSkirt.checked;
    applyClothingState();
    setHint(removeSkirt ? '已除去裙（平滑髖部）' : '已着返裙');
  });
}
document.getElementById('clear').addEventListener('click', () => { clearTears(); setHint('已清除破口'); });
document.getElementById('undo').addEventListener('click', () => { undoTear(); setHint('已撤銷'); });
document.getElementById('reset').addEventListener('click', () => {
  if (characterRoot) frameObject(characterRoot);
  else {
    camera.position.set(2.35, 0.52, 0.02);
    controls.target.set(0.02, 0.48, 0);
    controls.update();
  }
});

function frameObject(obj) {
  const box = new THREE.Box3().setFromObject(obj);
  obj.position.y -= box.min.y;
  const box2 = new THREE.Box3().setFromObject(obj);
  const size = box2.getSize(new THREE.Vector3());
  const center = box2.getCenter(new THREE.Vector3());
  // Prefer hip-height look-at; camera on +X (front)
  const target = new THREE.Vector3(center.x, Math.min(center.y, size.y * 0.48), center.z);
  controls.target.copy(target);
  const dist = Math.max(size.y * 1.45, 1.7);
  camera.position.set(target.x + dist, target.y + size.y * 0.02, target.z);
  controls.update();
  console.info('[SilkAndShade] bounds', box2.min.toArray(), box2.max.toArray());
}


/** Aim upper arms downward beside the torso (reference: relaxed hang). */
function poseArmsDown() {
  if (!bodyMesh || !bodyMesh.skeleton) return;
  const bones = bodyMesh.skeleton.bones;
  const byName = Object.fromEntries(bones.map((b) => [b.name, b]));

  /**
   * Rotate `bone` so the vector bone→child points along `worldTargetDir`.
   * Uses a world-space swing, then converts into the bone's parent local space.
   */
  function aimChildToward(bone, child, worldTargetDir) {
    if (!bone || !child) return;
    bone.updateWorldMatrix(true, false);
    child.updateWorldMatrix(true, false);
    const bonePos = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
    const childPos = new THREE.Vector3().setFromMatrixPosition(child.matrixWorld);
    const currentDir = childPos.sub(bonePos).normalize();
    const target = worldTargetDir.clone().normalize();
    if (currentDir.lengthSq() < 1e-8) return;
    const q = new THREE.Quaternion().setFromUnitVectors(currentDir, target);
    // Apply swing in world space, then bake into local quaternion
    const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const parent = bone.parent;
    const parentWorldQ = parent
      ? parent.getWorldQuaternion(new THREE.Quaternion())
      : new THREE.Quaternion();
    const newWorldQ = q.multiply(worldQ);
    const localQ = parentWorldQ.clone().invert().multiply(newWorldQ);
    bone.quaternion.copy(localQ);
    bone.updateMatrix();
    bone.updateWorldMatrix(true, true);
  }

  // Character faces +X; left = -Z, right = +Z, down = -Y.
  // Forward (+X) keeps arms in front of the back plane; outward (±Z) clears the hips.
  const leftDir = new THREE.Vector3(0.10, -1, -0.12).normalize();
  const rightDir = new THREE.Vector3(0.10, -1, 0.12).normalize();

  aimChildToward(byName.L_Upperarm, byName.L_Forearm || byName.L_Hand, leftDir);
  aimChildToward(byName.R_Upperarm, byName.R_Forearm || byName.R_Hand, rightDir);

  // Leave forearm bind deltas — only a tiny ease so hands aren't stiff
  if (byName.L_Forearm) byName.L_Forearm.rotateX(THREE.MathUtils.degToRad(8));
  if (byName.R_Forearm) byName.R_Forearm.rotateX(THREE.MathUtils.degToRad(8));

  bodyMesh.skeleton.update();
  bodyMesh.updateMatrixWorld(true);
}



/** Welded connected components → face rank (0 = largest). */
function computeFaceComponents(geometry) {
  const pos = geometry.attributes.position;
  const index = geometry.index;
  const nVert = pos.count;
  const keyOf = (i) => {
    const x = Math.round(pos.getX(i) * 1e5);
    const y = Math.round(pos.getY(i) * 1e5);
    const z = Math.round(pos.getZ(i) * 1e5);
    return `${x},${y},${z}`;
  };
  const weld = new Int32Array(nVert);
  const map = new Map();
  let weldCount = 0;
  for (let i = 0; i < nVert; i++) {
    const k = keyOf(i);
    if (map.has(k)) weld[i] = map.get(k);
    else { map.set(k, weldCount); weld[i] = weldCount++; }
  }
  const parent = new Int32Array(weldCount);
  for (let i = 0; i < weldCount; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[b] = a; };
  const nFace = index.count / 3;
  for (let t = 0; t < index.count; t += 3) {
    uni(weld[index.getX(t)], weld[index.getX(t + 1)]);
    uni(weld[index.getX(t + 1)], weld[index.getX(t + 2)]);
  }
  const comps = [];
  const rootTo = new Map();
  for (let t = 0; t < nFace; t++) {
    const r = find(weld[index.getX(t * 3)]);
    if (!rootTo.has(r)) {
      rootTo.set(r, comps.length);
      comps.push({
        tris: 0, faces: [],
        ymin: Infinity, ymax: -Infinity,
        zmin: Infinity, zmax: -Infinity,
        xmin: Infinity, xmax: -Infinity,
      });
    }
    comps[rootTo.get(r)].tris++;
    comps[rootTo.get(r)].faces.push(t);
  }
  for (let i = 0; i < nVert; i++) {
    const c = comps[rootTo.get(find(weld[i]))];
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    c.xmin = Math.min(c.xmin, x); c.xmax = Math.max(c.xmax, x);
    c.ymin = Math.min(c.ymin, y); c.ymax = Math.max(c.ymax, y);
    c.zmin = Math.min(c.zmin, z); c.zmax = Math.max(c.zmax, z);
  }
  comps.sort((a, b) => b.tris - a.tris);
  const faceToRank = new Int32Array(nFace);
  for (let r = 0; r < comps.length; r++) {
    for (const t of comps[r].faces) faceToRank[t] = r;
  }
  return { comps, faceToRank };
}

/** Identify shirt (wide sleeves) and skirt (hip band) from component stats. */
function identifyClothing(comps) {
  let shirt = -1, skirt = -1;
  let bestShirt = -1, bestSkirt = -1;
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i];
    const zSpan = c.zmax - c.zmin;
    const yMid = (c.ymin + c.ymax) * 0.5;
    const xSpan = c.xmax - c.xmin;
    // Shirt: torso height, very wide in Z (sleeves in T-pose)
    if (c.ymin > 0.55 && c.ymax < 0.95 && zSpan > 0.5 && c.tris > 4000) {
      if (zSpan > bestShirt) { bestShirt = zSpan; shirt = i; }
    }
    // Skirt: around hips, moderate width, not legs
    if (yMid > 0.45 && yMid < 0.65 && c.ymin > 0.4 && c.ymax < 0.75 && zSpan < 0.35 && xSpan > 0.12 && c.tris > 1500 && c.tris < 6000) {
      if (c.tris > bestSkirt) { bestSkirt = c.tris; skirt = i; }
    }
  }
  return { shirt, skirt };
}

function sampleSkinColor(mesh, faceToRank, bodyRank, legRank) {
  const geo = mesh.geometry;
  const uv = geo.attributes.uv;
  const index = geo.index;
  if (!albedoCtx || !albedoCanvas) return new THREE.Color(0xf0c4b0);
  const W = albedoCanvas.width, H = albedoCanvas.height;
  const pick = (rank, n) => {
    const faces = [];
    for (let t = 0; t < faceToRank.length; t++) if (faceToRank[t] === rank) faces.push(t);
    if (!faces.length) return null;
    let sr = 0, sg = 0, sb = 0, sc = 0;
    // Prefer brighter warm texels
    const samples = [];
    for (let i = 0; i < Math.min(n, faces.length); i++) {
      const t = faces[(i * 97 + 13) % faces.length];
      const vi = index.getX(t * 3);
      const u = uv.getX(vi), v = uv.getY(vi);
      const x = Math.max(0, Math.min(W - 1, Math.floor(u * W)));
      const y = Math.max(0, Math.min(H - 1, Math.floor((1 - v) * H)));
      const d = albedoCtx.getImageData(x, y, 1, 1).data;
      samples.push({ r: d[0], g: d[1], b: d[2], lum: d[0] * 0.5 + d[1] * 0.35 + d[2] * 0.15 });
    }
    samples.sort((a, b) => b.lum - a.lum);
    const top = samples.slice(0, Math.max(5, Math.floor(samples.length * 0.35)));
    for (const s of top) { sr += s.r; sg += s.g; sb += s.b; sc++; }
    return sc ? { r: sr / sc, g: sg / sc, b: sb / sc } : null;
  };
  const body = bodyRank >= 0 ? pick(bodyRank, 120) : null;
  const legs = legRank >= 0 ? pick(legRank, 80) : null;
  // Bias toward body (face/neck) which is less sheer than stockings
  let r, g, b;
  if (body && legs) {
    r = body.r * 0.7 + legs.r * 0.3;
    g = body.g * 0.7 + legs.g * 0.3;
    b = body.b * 0.7 + legs.b * 0.3;
  } else if (body) { r = body.r; g = body.g; b = body.b; }
  else if (legs) { r = legs.r; g = legs.g; b = legs.b; }
  else { return new THREE.Color(0xf0c4b0); }
  // Blend toward a known fair anime skin so ACES won't blow it to chalk white
  const target = { r: 232, g: 186, b: 168 }; // warm peach
  r = r * 0.35 + target.r * 0.65;
  g = g * 0.35 + target.g * 0.65;
  b = b * 0.35 + target.b * 0.65;
  // Keep mid luminance (~0.55–0.7) so highlights don't clip
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum > 200) {
    const s = 190 / lum;
    r *= s; g *= s; b *= s;
  }
  return new THREE.Color(r / 255, g / 255, b / 255);
}

/** Reorder indices into material groups and build a waist bridge. */
function setupClothingParts(mesh) {
  const g = mesh.geometry;
  if (!g.index) return null;
  const { comps, faceToRank } = computeFaceComponents(g);
  const { shirt, skirt } = identifyClothing(comps);
  console.info('[SilkAndShade] clothing comps shirt=', shirt, 'skirt=', skirt, 'nComp=', comps.length);
  if (shirt < 0 && skirt < 0) {
    console.warn('[SilkAndShade] could not identify shirt/skirt components');
    return null;
  }

  const nFace = faceToRank.length;
  const orig = g.index.array;
  const pos = g.attributes.position;

  // Buttons, cuff buttons and collar tabs are separate small shells.
  const detailRanks = new Set();
  for (let i = 0; i < comps.length; i++) {
    if (i === shirt || i === skirt) continue;
    const c = comps[i];
    if (c.tris <= 130 && c.ymin > 0.65 && c.ymax < 0.83) detailRanks.add(i);
  }
  console.info('[SilkAndShade] detail ranks', [...detailRanks].join(','));

  const other = [], shirtBody = [], shirtHide = [], shirtCollar = [], detailIdx = [], skirtIdx = [];
  const COLLAR_Y = 0.828;
  for (let t = 0; t < nFace; t++) {
    const a = orig[t * 3], b = orig[t * 3 + 1], c = orig[t * 3 + 2];
    const rank = faceToRank[t];
    if (shirt >= 0 && rank === shirt) {
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const TORSO_CX = 0.021;
      // Hide shirt torso under the shell (bust + midriff) so the sculpted chest shows.
      // Stop before the shoulder band so arm joins do not open into off-shoulder holes;
      // sleeves stay as skin-coloured shirtBody.
      const underShell = cy >= 0.660 && cy < 0.788
        && Math.abs(cx - TORSO_CX) < 0.068 && Math.abs(cz) < 0.112;
      if (cy >= COLLAR_Y) shirtCollar.push(a, b, c);
      else if (underShell || (cy < 0.700 && Math.abs(cz) < 0.115) || (cy > 0.812 && Math.abs(cz) < 0.07)) shirtHide.push(a, b, c);
      else shirtBody.push(a, b, c);
    } else if (skirt >= 0 && rank === skirt) {
      skirtIdx.push(a, b, c);
    } else if (detailRanks.has(rank)) {
      detailIdx.push(a, b, c);
    } else {
      other.push(a, b, c);
    }
  }

  const merged = new Uint32Array(other.length + shirtBody.length + shirtHide.length + shirtCollar.length + detailIdx.length + skirtIdx.length);
  let cursor = 0;
  const ranges = {};
  const place = (name, arr) => {
    ranges[name] = { start: cursor, count: arr.length };
    merged.set(arr, cursor);
    cursor += arr.length;
  };
  place('other', other);
  place('shirt', shirtBody);
  place('shirtHide', shirtHide);
  place('collar', shirtCollar);
  place('detail', detailIdx);
  place('skirt', skirtIdx);
  g.setIndex(new THREE.BufferAttribute(merged, 1));
  g.clearGroups();
  console.info('[SilkAndShade] ranges', JSON.stringify(ranges));

  const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  let bodyRank = -1;
  for (let i = 0; i < comps.length; i++) {
    if (i === shirt || i === skirt) continue;
    const c = comps[i];
    const zSpan = c.zmax - c.zmin;
    if (c.ymin > 0.7 && zSpan < 0.15 && c.tris > 2000) { bodyRank = i; break; }
  }
  let skinColor = sampleSkinColor(mesh, faceToRank, bodyRank, 0);
  {
    const peach = new THREE.Color(0xe8b49a);
    skinColor = skinColor.clone().lerp(peach, 0.35);
    console.info('[SilkAndShade] skin', '#' + skinColor.getHexString());
  }
  const skinMat = new THREE.MeshStandardMaterial({
    color: skinColor,
    roughness: 0.62,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const hideMat = new THREE.MeshBasicMaterial({
    visible: false,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });

  let stockingColor = new THREE.Color(0xa87a6c);
  {
    const legs = sampleSkinColor(mesh, faceToRank, -1, 0);
    stockingColor = legs.clone().lerp(new THREE.Color(0x9a6e62), 0.35);
  }

  // Waist bridge between the stocking hips (top ~0.586) and the shirt hem (~0.654).
  // Rings follow the measured cross-sections so the join is a waist, not a panel.
  const hipFill = buildWaistBridge(stockingColor);
  mesh.add(hipFill);
  const torsoShell = buildRingShell(TORSO_RINGS, skinColor, 'torsoShell');
  mesh.add(torsoShell);

  mesh.material = [origMat, skinMat, hideMat];
  clothingParts = {
    ranges,
    shirtRank: shirt,
    skirtRank: skirt,
    skinMat,
    hideMat,
    origMat,
    hipFill,
    torsoShell,
    bodyProxy: null,
    skinColor,
    stockingColor,
    comps,
  };
  applyClothingState();
  return clothingParts;
}

const WAIST_RINGS = [
  [
    [0.04309, 0.54704, -0.00014],
    [0.04284, 0.54739, 0.00469],
    [0.04185, 0.54810, 0.00939],
    [0.04077, 0.54885, 0.01409],
    [0.03948, 0.54962, 0.01872],
    [0.03819, 0.55039, 0.02336],
    [0.03698, 0.55124, 0.02801],
    [0.03584, 0.55196, 0.03269],
    [0.03500, 0.55232, 0.03744],
    [0.03435, 0.55232, 0.04223],
    [0.03305, 0.55252, 0.04686],
    [0.03076, 0.55429, 0.05093],
    [0.02755, 0.55500, 0.05444],
    [0.02381, 0.55525, 0.05745],
    [0.01943, 0.55525, 0.05952],
    [0.01477, 0.55482, 0.06058],
    [0.00999, 0.55422, 0.06109],
    [0.00522, 0.55369, 0.06033],
    [0.00052, 0.55310, 0.05933],
    [-0.00399, 0.55231, 0.05764],
    [-0.00845, 0.55146, 0.05586],
    [-0.01284, 0.55048, 0.05393],
    [-0.01715, 0.54959, 0.05184],
    [-0.02134, 0.54883, 0.04947],
    [-0.02541, 0.54792, 0.04693],
    [-0.02933, 0.54684, 0.04419],
    [-0.03178, 0.54861, 0.04072],
    [-0.03344, 0.55194, 0.03685],
    [-0.03573, 0.55177, 0.03287],
    [-0.03782, 0.55049, 0.02865],
    [-0.03910, 0.54942, 0.02404],
    [-0.03915, 0.54826, 0.01927],
    [-0.03839, 0.54687, 0.01462],
    [-0.03692, 0.54564, 0.01010],
    [-0.03470, 0.54391, 0.00599],
    [-0.03180, 0.54268, 0.00221],
    [-0.02894, 0.54157, -0.00144],
    [-0.03213, 0.54275, -0.00498],
    [-0.03504, 0.54411, -0.00869],
    [-0.03717, 0.54581, -0.01286],
    [-0.03860, 0.54716, -0.01737],
    [-0.03915, 0.54852, -0.02205],
    [-0.03874, 0.54984, -0.02674],
    [-0.03741, 0.55132, -0.03128],
    [-0.03477, 0.55243, -0.03526],
    [-0.03271, 0.55070, -0.03918],
    [-0.03094, 0.54752, -0.04306],
    [-0.02774, 0.54718, -0.04618],
    [-0.02382, 0.54827, -0.04892],
    [-0.01969, 0.54928, -0.05133],
    [-0.01552, 0.55029, -0.05369],
    [-0.01122, 0.55106, -0.05586],
    [-0.00691, 0.55181, -0.05801],
    [-0.00241, 0.55259, -0.05971],
    [0.00211, 0.55337, -0.06131],
    [0.00687, 0.55416, -0.06207],
    [0.01163, 0.55491, -0.06254],
    [0.01643, 0.55551, -0.06210],
    [0.02097, 0.55574, -0.06062],
    [0.02525, 0.55566, -0.05842],
    [0.02879, 0.55496, -0.05514],
    [0.03157, 0.55353, -0.05137],
    [0.03366, 0.55232, -0.04718],
    [0.03472, 0.55232, -0.04247],
    [0.03500, 0.55218, -0.03765],
    [0.03604, 0.55167, -0.03294],
    [0.03744, 0.55084, -0.02834],
    [0.03879, 0.55003, -0.02373],
    [0.04009, 0.54926, -0.01909],
    [0.04130, 0.54848, -0.01443],
    [0.04242, 0.54770, -0.00975],
    [0.04297, 0.54720, -0.00498],
  ],
  [
    [0.05949, 0.57704, 0.00010],
    [0.05914, 0.57739, 0.00683],
    [0.05776, 0.57810, 0.01340],
    [0.05625, 0.57885, 0.01994],
    [0.05446, 0.57962, 0.02641],
    [0.05265, 0.58039, 0.03287],
    [0.05096, 0.58124, 0.03936],
    [0.04938, 0.58196, 0.04588],
    [0.04820, 0.58232, 0.05251],
    [0.04730, 0.58232, 0.05919],
    [0.04549, 0.58252, 0.06564],
    [0.04229, 0.58429, 0.07132],
    [0.03782, 0.58500, 0.07621],
    [0.03261, 0.58525, 0.08040],
    [0.02650, 0.58525, 0.08330],
    [0.01999, 0.58482, 0.08477],
    [0.01333, 0.58422, 0.08549],
    [0.00668, 0.58369, 0.08442],
    [0.00012, 0.58310, 0.08303],
    [-0.00616, 0.58231, 0.08068],
    [-0.01238, 0.58146, 0.07819],
    [-0.01850, 0.58048, 0.07550],
    [-0.02451, 0.57959, 0.07258],
    [-0.03036, 0.57883, 0.06928],
    [-0.03603, 0.57792, 0.06574],
    [-0.04149, 0.57684, 0.06192],
    [-0.04491, 0.57861, 0.05708],
    [-0.04723, 0.58194, 0.05168],
    [-0.05042, 0.58177, 0.04613],
    [-0.05334, 0.58049, 0.04025],
    [-0.05512, 0.57942, 0.03382],
    [-0.05518, 0.57826, 0.02717],
    [-0.05413, 0.57687, 0.02069],
    [-0.05207, 0.57564, 0.01438],
    [-0.04898, 0.57391, 0.00866],
    [-0.04494, 0.57268, 0.00339],
    [-0.04096, 0.57157, -0.00171],
    [-0.04540, 0.57275, -0.00665],
    [-0.04947, 0.57411, -0.01183],
    [-0.05243, 0.57581, -0.01763],
    [-0.05442, 0.57716, -0.02392],
    [-0.05518, 0.57852, -0.03045],
    [-0.05462, 0.57984, -0.03699],
    [-0.05276, 0.58132, -0.04331],
    [-0.04909, 0.58243, -0.04887],
    [-0.04621, 0.58070, -0.05433],
    [-0.04374, 0.57752, -0.05975],
    [-0.03928, 0.57718, -0.06410],
    [-0.03382, 0.57827, -0.06792],
    [-0.02805, 0.57928, -0.07128],
    [-0.02224, 0.58029, -0.07457],
    [-0.01624, 0.58106, -0.07759],
    [-0.01024, 0.58181, -0.08059],
    [-0.00397, 0.58259, -0.08297],
    [0.00235, 0.58337, -0.08520],
    [0.00897, 0.58416, -0.08626],
    [0.01562, 0.58491, -0.08691],
    [0.02232, 0.58551, -0.08630],
    [0.02864, 0.58574, -0.08424],
    [0.03462, 0.58566, -0.08116],
    [0.03954, 0.58496, -0.07659],
    [0.04342, 0.58353, -0.07133],
    [0.04634, 0.58232, -0.06549],
    [0.04782, 0.58232, -0.05892],
    [0.04821, 0.58218, -0.05221],
    [0.04965, 0.58167, -0.04563],
    [0.05161, 0.58084, -0.03922],
    [0.05350, 0.58003, -0.03278],
    [0.05531, 0.57926, -0.02632],
    [0.05699, 0.57848, -0.01983],
    [0.05855, 0.57770, -0.01330],
    [0.05933, 0.57720, -0.00664],
  ],
  [
    [0.06044, 0.60615, 0.00002],
    [0.05995, 0.60636, 0.00576],
    [0.05894, 0.60680, 0.01140],
    [0.05771, 0.60727, 0.01702],
    [0.05608, 0.60792, 0.02250],
    [0.05436, 0.60860, 0.02796],
    [0.05263, 0.60933, 0.03338],
    [0.05085, 0.60986, 0.03877],
    [0.04930, 0.60998, 0.04424],
    [0.04789, 0.61000, 0.04971],
    [0.04571, 0.61036, 0.05487],
    [0.04262, 0.61167, 0.05951],
    [0.03869, 0.61233, 0.06360],
    [0.03415, 0.61270, 0.06705],
    [0.02900, 0.61292, 0.06962],
    [0.02350, 0.61277, 0.07114],
    [0.01787, 0.61262, 0.07201],
    [0.01220, 0.61253, 0.07159],
    [0.00656, 0.61231, 0.07087],
    [0.00109, 0.61177, 0.06942],
    [-0.00431, 0.61118, 0.06771],
    [-0.00957, 0.61080, 0.06548],
    [-0.01473, 0.61023, 0.06301],
    [-0.01969, 0.60962, 0.06014],
    [-0.02439, 0.60891, 0.05690],
    [-0.02889, 0.60808, 0.05342],
    [-0.03199, 0.60904, 0.04918],
    [-0.03412, 0.61104, 0.04443],
    [-0.03670, 0.61084, 0.03953],
    [-0.03921, 0.60985, 0.03448],
    [-0.04086, 0.60900, 0.02902],
    [-0.04134, 0.60810, 0.02339],
    [-0.04105, 0.60715, 0.01783],
    [-0.04007, 0.60639, 0.01236],
    [-0.03832, 0.60532, 0.00724],
    [-0.03592, 0.60456, 0.00239],
    [-0.03339, 0.60387, -0.00236],
    [-0.03604, 0.60460, -0.00700],
    [-0.03825, 0.60555, -0.01176],
    [-0.03976, 0.60671, -0.01691],
    [-0.04061, 0.60768, -0.02234],
    [-0.04062, 0.60855, -0.02790],
    [-0.04004, 0.60948, -0.03352],
    [-0.03848, 0.61056, -0.03894],
    [-0.03545, 0.61150, -0.04376],
    [-0.03295, 0.61046, -0.04856],
    [-0.03046, 0.60860, -0.05313],
    [-0.02653, 0.60861, -0.05689],
    [-0.02184, 0.60949, -0.06013],
    [-0.01693, 0.61032, -0.06304],
    [-0.01185, 0.61085, -0.06566],
    [-0.00666, 0.61125, -0.06807],
    [-0.00136, 0.61184, -0.07006],
    [0.00404, 0.61254, -0.07191],
    [0.00947, 0.61276, -0.07305],
    [0.01514, 0.61305, -0.07351],
    [0.02076, 0.61338, -0.07348],
    [0.02635, 0.61365, -0.07244],
    [0.03163, 0.61357, -0.07039],
    [0.03668, 0.61329, -0.06768],
    [0.04103, 0.61256, -0.06398],
    [0.04443, 0.61153, -0.05950],
    [0.04728, 0.61047, -0.05473],
    [0.04912, 0.61019, -0.04941],
    [0.04963, 0.61008, -0.04371],
    [0.05167, 0.60960, -0.03870],
    [0.05354, 0.60890, -0.03335],
    [0.05526, 0.60826, -0.02787],
    [0.05683, 0.60771, -0.02235],
    [0.05823, 0.60723, -0.01678],
    [0.05935, 0.60674, -0.01116],
    [0.06035, 0.60625, -0.00572],
  ],
  [
    [0.06130, 0.63219, -0.00006],
    [0.06068, 0.63229, 0.00479],
    [0.05999, 0.63249, 0.00962],
    [0.05901, 0.63270, 0.01440],
    [0.05753, 0.63324, 0.01901],
    [0.05588, 0.63383, 0.02357],
    [0.05411, 0.63446, 0.02804],
    [0.05217, 0.63483, 0.03242],
    [0.05029, 0.63472, 0.03684],
    [0.04841, 0.63477, 0.04122],
    [0.04591, 0.63526, 0.04524],
    [0.04292, 0.63618, 0.04894],
    [0.03947, 0.63678, 0.05231],
    [0.03553, 0.63727, 0.05511],
    [0.03123, 0.63768, 0.05738],
    [0.02665, 0.63779, 0.05895],
    [0.02193, 0.63802, 0.05994],
    [0.01714, 0.63834, 0.06011],
    [0.01233, 0.63845, 0.05999],
    [0.00757, 0.63812, 0.05935],
    [0.00290, 0.63778, 0.05833],
    [-0.00158, 0.63793, 0.05651],
    [-0.00598, 0.63765, 0.05444],
    [-0.01015, 0.63717, 0.05196],
    [-0.01398, 0.63663, 0.04899],
    [-0.01762, 0.63603, 0.04581],
    [-0.02043, 0.63626, 0.04211],
    [-0.02240, 0.63708, 0.03795],
    [-0.02443, 0.63685, 0.03363],
    [-0.02658, 0.63611, 0.02932],
    [-0.02810, 0.63546, 0.02473],
    [-0.02896, 0.63480, 0.02000],
    [-0.02935, 0.63425, 0.01527],
    [-0.02933, 0.63391, 0.01055],
    [-0.02878, 0.63342, 0.00597],
    [-0.02784, 0.63308, 0.00149],
    [-0.02662, 0.63277, -0.00293],
    [-0.02766, 0.63310, -0.00731],
    [-0.02821, 0.63368, -0.01170],
    [-0.02842, 0.63436, -0.01626],
    [-0.02826, 0.63498, -0.02093],
    [-0.02758, 0.63542, -0.02562],
    [-0.02700, 0.63600, -0.03042],
    [-0.02570, 0.63672, -0.03503],
    [-0.02325, 0.63751, -0.03919],
    [-0.02109, 0.63709, -0.04340],
    [-0.01858, 0.63642, -0.04722],
    [-0.01513, 0.63672, -0.05044],
    [-0.01112, 0.63742, -0.05316],
    [-0.00697, 0.63810, -0.05566],
    [-0.00256, 0.63819, -0.05769],
    [0.00192, 0.63827, -0.05956],
    [0.00659, 0.63870, -0.06063],
    [0.01120, 0.63934, -0.06203],
    [0.01585, 0.63905, -0.06218],
    [0.02065, 0.63890, -0.06210],
    [0.02535, 0.63886, -0.06147],
    [0.02995, 0.63882, -0.06005],
    [0.03431, 0.63848, -0.05801],
    [0.03853, 0.63801, -0.05562],
    [0.04237, 0.63726, -0.05270],
    [0.04534, 0.63658, -0.04892],
    [0.04811, 0.63565, -0.04510],
    [0.05029, 0.63513, -0.04091],
    [0.05090, 0.63504, -0.03610],
    [0.05347, 0.63459, -0.03250],
    [0.05527, 0.63401, -0.02809],
    [0.05683, 0.63351, -0.02348],
    [0.05819, 0.63316, -0.01880],
    [0.05934, 0.63295, -0.01406],
    [0.06006, 0.63273, -0.00924],
    [0.06127, 0.63224, -0.00491],
  ],
  [
    [0.06242, 0.66764, -0.00010],
    [0.06170, 0.66764, 0.00405],
    [0.06128, 0.66764, 0.00824],
    [0.06049, 0.66764, 0.01238],
    [0.05911, 0.66809, 0.01631],
    [0.05752, 0.66862, 0.02017],
    [0.05570, 0.66916, 0.02389],
    [0.05360, 0.66939, 0.02747],
    [0.05142, 0.66911, 0.03106],
    [0.04914, 0.66916, 0.03459],
    [0.04635, 0.66978, 0.03769],
    [0.04341, 0.67036, 0.04065],
    [0.04032, 0.67092, 0.04346],
    [0.03684, 0.67150, 0.04574],
    [0.03321, 0.67207, 0.04779],
    [0.02933, 0.67239, 0.04941],
    [0.02534, 0.67295, 0.05052],
    [0.02123, 0.67359, 0.05118],
    [0.01705, 0.67397, 0.05156],
    [0.01284, 0.67382, 0.05158],
    [0.00874, 0.67368, 0.05112],
    [0.00485, 0.67427, 0.04962],
    [0.00105, 0.67424, 0.04788],
    [-0.00250, 0.67386, 0.04570],
    [-0.00565, 0.67346, 0.04292],
    [-0.00861, 0.67304, 0.03995],
    [-0.01122, 0.67268, 0.03666],
    [-0.01306, 0.67252, 0.03295],
    [-0.01465, 0.67227, 0.02907],
    [-0.01652, 0.67174, 0.02533],
    [-0.01796, 0.67125, 0.02142],
    [-0.01914, 0.67079, 0.01740],
    [-0.02010, 0.67057, 0.01331],
    [-0.02088, 0.67057, 0.00917],
    [-0.02133, 0.67057, 0.00499],
    [-0.02159, 0.67057, 0.00078],
    [-0.02144, 0.67057, -0.00343],
    [-0.02116, 0.67057, -0.00763],
    [-0.02034, 0.67084, -0.01176],
    [-0.01947, 0.67113, -0.01587],
    [-0.01845, 0.67146, -0.01995],
    [-0.01721, 0.67155, -0.02397],
    [-0.01661, 0.67185, -0.02813],
    [-0.01553, 0.67227, -0.03211],
    [-0.01353, 0.67293, -0.03577],
    [-0.01163, 0.67301, -0.03952],
    [-0.00907, 0.67332, -0.04276],
    [-0.00598, 0.67388, -0.04557],
    [-0.00252, 0.67443, -0.04788],
    [0.00104, 0.67497, -0.05007],
    [0.00495, 0.67471, -0.05163],
    [0.00889, 0.67451, -0.05306],
    [0.01308, 0.67483, -0.05338],
    [0.01707, 0.67541, -0.05441],
    [0.02111, 0.67471, -0.05375],
    [0.02525, 0.67418, -0.05322],
    [0.02924, 0.67383, -0.05208],
    [0.03305, 0.67354, -0.05032],
    [0.03669, 0.67299, -0.04827],
    [0.04026, 0.67236, -0.04612],
    [0.04371, 0.67160, -0.04382],
    [0.04635, 0.67121, -0.04059],
    [0.04910, 0.67039, -0.03753],
    [0.05157, 0.66967, -0.03423],
    [0.05227, 0.66959, -0.03013],
    [0.05531, 0.66918, -0.02766],
    [0.05707, 0.66869, -0.02399],
    [0.05852, 0.66831, -0.02005],
    [0.05972, 0.66813, -0.01602],
    [0.06066, 0.66813, -0.01192],
    [0.06106, 0.66813, -0.00772],
    [0.06245, 0.66764, -0.00426],
  ],
];

const TORSO_RINGS = [
  [
    [-0.02210, 0.64800, 0.00000],
    [-0.02200, 0.64800, -0.00266],
    [-0.02185, 0.64800, -0.00536],
    [-0.02163, 0.64800, -0.00808],
    [-0.02108, 0.64800, -0.01083],
    [-0.02049, 0.64800, -0.01367],
    [-0.01985, 0.64800, -0.01663],
    [-0.01906, 0.64800, -0.01978],
    [-0.01806, 0.64800, -0.02313],
    [-0.01726, 0.64800, -0.02722],
    [-0.01620, 0.64800, -0.03180],
    [-0.01419, 0.64800, -0.03596],
    [-0.01178, 0.64800, -0.04055],
    [-0.00845, 0.64800, -0.04444],
    [-0.00444, 0.64800, -0.04765],
    [0.00005, 0.64800, -0.05051],
    [0.00500, 0.64800, -0.05268],
    [0.01035, 0.64800, -0.05423],
    [0.01601, 0.64800, -0.05516],
    [0.02164, 0.64800, -0.05480],
    [0.02731, 0.64800, -0.05382],
    [0.03268, 0.64800, -0.05176],
    [0.03774, 0.64800, -0.04899],
    [0.04270, 0.64800, -0.04590],
    [0.04684, 0.64800, -0.04183],
    [0.05063, 0.64800, -0.03744],
    [0.05300, 0.64800, -0.03209],
    [0.05662, 0.64800, -0.02759],
    [0.05891, 0.64800, -0.02233],
    [0.06065, 0.64800, -0.01688],
    [0.06186, 0.64800, -0.01131],
    [0.06304, 0.64800, -0.00570],
    [0.06354, 0.64800, -0.00000],
    [0.06266, 0.64800, 0.00568],
    [0.06185, 0.64800, 0.01131],
    [0.06016, 0.64800, 0.01673],
    [0.05792, 0.64800, 0.02191],
    [0.05526, 0.64800, 0.02686],
    [0.05239, 0.64800, 0.03165],
    [0.04918, 0.64800, 0.03624],
    [0.04533, 0.64800, 0.04031],
    [0.04124, 0.64800, 0.04414],
    [0.03654, 0.64800, 0.04719],
    [0.03157, 0.64800, 0.04967],
    [0.02630, 0.64800, 0.05138],
    [0.02087, 0.64800, 0.05226],
    [0.01549, 0.64800, 0.05259],
    [0.01017, 0.64800, 0.05229],
    [0.00500, 0.64800, 0.05068],
    [0.00026, 0.64800, 0.04840],
    [-0.00399, 0.64800, 0.04543],
    [-0.00768, 0.64800, 0.04195],
    [-0.01082, 0.64800, 0.03830],
    [-0.01319, 0.64800, 0.03408],
    [-0.01495, 0.64800, 0.02988],
    [-0.01666, 0.64800, 0.02643],
    [-0.01798, 0.64800, 0.02304],
    [-0.01902, 0.64800, 0.01978],
    [-0.01988, 0.64800, 0.01667],
    [-0.02058, 0.64800, 0.01368],
    [-0.02112, 0.64800, 0.01085],
    [-0.02154, 0.64800, 0.00807],
    [-0.02183, 0.64800, 0.00534],
    [-0.02201, 0.64800, 0.00267],
  ],
  [
    [-0.02236, 0.65600, 0.00000],
    [-0.02227, 0.65600, -0.00269],
    [-0.02211, 0.65600, -0.00542],
    [-0.02189, 0.65600, -0.00816],
    [-0.02133, 0.65600, -0.01093],
    [-0.02074, 0.65600, -0.01381],
    [-0.02010, 0.65600, -0.01679],
    [-0.01930, 0.65600, -0.01998],
    [-0.01829, 0.65600, -0.02336],
    [-0.01748, 0.65600, -0.02748],
    [-0.01641, 0.65600, -0.03211],
    [-0.01438, 0.65600, -0.03631],
    [-0.01195, 0.65600, -0.04094],
    [-0.00858, 0.65600, -0.04487],
    [-0.00454, 0.65600, -0.04812],
    [0.00000, 0.65600, -0.05100],
    [0.00500, 0.65600, -0.05320],
    [0.01041, 0.65600, -0.05476],
    [0.01614, 0.65600, -0.05570],
    [0.02182, 0.65600, -0.05534],
    [0.02755, 0.65600, -0.05434],
    [0.03298, 0.65600, -0.05227],
    [0.03810, 0.65600, -0.04947],
    [0.04310, 0.65600, -0.04635],
    [0.04729, 0.65600, -0.04224],
    [0.05112, 0.65600, -0.03780],
    [0.05351, 0.65600, -0.03240],
    [0.05717, 0.65600, -0.02786],
    [0.05946, 0.65600, -0.02255],
    [0.06121, 0.65600, -0.01705],
    [0.06240, 0.65600, -0.01143],
    [0.06359, 0.65600, -0.00576],
    [0.06409, 0.65600, -0.00000],
    [0.06321, 0.65600, 0.00574],
    [0.06240, 0.65600, 0.01142],
    [0.06071, 0.65600, 0.01689],
    [0.05846, 0.65600, 0.02213],
    [0.05579, 0.65600, 0.02712],
    [0.05289, 0.65600, 0.03196],
    [0.04966, 0.65600, 0.03659],
    [0.04577, 0.65600, 0.04071],
    [0.04164, 0.65600, 0.04457],
    [0.03689, 0.65600, 0.04765],
    [0.03186, 0.65600, 0.05016],
    [0.02654, 0.65600, 0.05188],
    [0.02106, 0.65600, 0.05277],
    [0.01562, 0.65600, 0.05311],
    [0.01022, 0.65600, 0.05281],
    [0.00500, 0.65600, 0.05117],
    [0.00021, 0.65600, 0.04887],
    [-0.00408, 0.65600, 0.04587],
    [-0.00781, 0.65600, 0.04236],
    [-0.01098, 0.65600, 0.03868],
    [-0.01337, 0.65600, 0.03441],
    [-0.01515, 0.65600, 0.03018],
    [-0.01687, 0.65600, 0.02669],
    [-0.01820, 0.65600, 0.02327],
    [-0.01926, 0.65600, 0.01998],
    [-0.02012, 0.65600, 0.01683],
    [-0.02083, 0.65600, 0.01381],
    [-0.02137, 0.65600, 0.01096],
    [-0.02180, 0.65600, 0.00815],
    [-0.02209, 0.65600, 0.00539],
    [-0.02227, 0.65600, 0.00269],
  ],
  [
    [-0.02422, 0.66400, 0.00000],
    [-0.02410, 0.66400, -0.00287],
    [-0.02385, 0.66400, -0.00576],
    [-0.02348, 0.66400, -0.00864],
    [-0.02279, 0.66400, -0.01153],
    [-0.02208, 0.66400, -0.01451],
    [-0.02138, 0.66400, -0.01764],
    [-0.02061, 0.66400, -0.02105],
    [-0.01963, 0.66400, -0.02469],
    [-0.01866, 0.66400, -0.02891],
    [-0.01729, 0.66400, -0.03343],
    [-0.01502, 0.66400, -0.03749],
    [-0.01233, 0.66400, -0.04186],
    [-0.00881, 0.66400, -0.04561],
    [-0.00467, 0.66400, -0.04874],
    [-0.00005, 0.66400, -0.05147],
    [0.00500, 0.66400, -0.05356],
    [0.01044, 0.66400, -0.05507],
    [0.01625, 0.66400, -0.05601],
    [0.02201, 0.66400, -0.05579],
    [0.02785, 0.66400, -0.05490],
    [0.03344, 0.66400, -0.05298],
    [0.03878, 0.66400, -0.05034],
    [0.04400, 0.66400, -0.04732],
    [0.04851, 0.66400, -0.04333],
    [0.05260, 0.66400, -0.03890],
    [0.05531, 0.66400, -0.03351],
    [0.05882, 0.66400, -0.02868],
    [0.06101, 0.66400, -0.02316],
    [0.06267, 0.66400, -0.01748],
    [0.06386, 0.66400, -0.01172],
    [0.06505, 0.66400, -0.00591],
    [0.06561, 0.66400, -0.00000],
    [0.06498, 0.66400, 0.00592],
    [0.06429, 0.66400, 0.01180],
    [0.06278, 0.66400, 0.01751],
    [0.06066, 0.66400, 0.02301],
    [0.05800, 0.66400, 0.02824],
    [0.05491, 0.66400, 0.03322],
    [0.05137, 0.66400, 0.03789],
    [0.04718, 0.66400, 0.04199],
    [0.04271, 0.66400, 0.04574],
    [0.03771, 0.66400, 0.04872],
    [0.03246, 0.66400, 0.05111],
    [0.02696, 0.66400, 0.05271],
    [0.02134, 0.66400, 0.05347],
    [0.01580, 0.66400, 0.05366],
    [0.01026, 0.66400, 0.05325],
    [0.00500, 0.66400, 0.05171],
    [0.00014, 0.66400, 0.04955],
    [-0.00426, 0.66400, 0.04674],
    [-0.00814, 0.66400, 0.04343],
    [-0.01149, 0.66400, 0.03990],
    [-0.01412, 0.66400, 0.03581],
    [-0.01613, 0.66400, 0.03164],
    [-0.01795, 0.66400, 0.02800],
    [-0.01935, 0.66400, 0.02441],
    [-0.02047, 0.66400, 0.02096],
    [-0.02141, 0.66400, 0.01769],
    [-0.02224, 0.66400, 0.01457],
    [-0.02292, 0.66400, 0.01159],
    [-0.02347, 0.66400, 0.00866],
    [-0.02387, 0.66400, 0.00575],
    [-0.02412, 0.66400, 0.00287],
  ],
  [
    [-0.02648, 0.67200, 0.00000],
    [-0.02636, 0.67200, -0.00309],
    [-0.02607, 0.67200, -0.00620],
    [-0.02562, 0.67200, -0.00929],
    [-0.02489, 0.67200, -0.01240],
    [-0.02411, 0.67200, -0.01559],
    [-0.02333, 0.67200, -0.01894],
    [-0.02243, 0.67200, -0.02253],
    [-0.02124, 0.67200, -0.02629],
    [-0.01991, 0.67200, -0.03041],
    [-0.01816, 0.67200, -0.03472],
    [-0.01564, 0.67200, -0.03864],
    [-0.01272, 0.67200, -0.04281],
    [-0.00907, 0.67200, -0.04646],
    [-0.00483, 0.67200, -0.04954],
    [-0.00013, 0.67200, -0.05224],
    [0.00500, 0.67200, -0.05437],
    [0.01052, 0.67200, -0.05597],
    [0.01658, 0.67200, -0.05698],
    [0.02249, 0.67200, -0.05689],
    [0.02847, 0.67200, -0.05604],
    [0.03424, 0.67200, -0.05415],
    [0.03978, 0.67200, -0.05153],
    [0.04521, 0.67200, -0.04851],
    [0.05007, 0.67200, -0.04460],
    [0.05447, 0.67200, -0.04016],
    [0.05751, 0.67200, -0.03475],
    [0.06084, 0.67200, -0.02960],
    [0.06287, 0.67200, -0.02384],
    [0.06432, 0.67200, -0.01795],
    [0.06535, 0.67200, -0.01203],
    [0.06638, 0.67200, -0.00606],
    [0.06687, 0.67200, -0.00000],
    [0.06636, 0.67200, 0.00607],
    [0.06579, 0.67200, 0.01211],
    [0.06456, 0.67200, 0.01803],
    [0.06278, 0.67200, 0.02379],
    [0.06034, 0.67200, 0.02933],
    [0.05726, 0.67200, 0.03456],
    [0.05352, 0.67200, 0.03939],
    [0.04909, 0.67200, 0.04360],
    [0.04430, 0.67200, 0.04737],
    [0.03900, 0.67200, 0.05033],
    [0.03344, 0.67200, 0.05260],
    [0.02768, 0.67200, 0.05405],
    [0.02188, 0.67200, 0.05470],
    [0.01619, 0.67200, 0.05479],
    [0.01036, 0.67200, 0.05433],
    [0.00500, 0.67200, 0.05289],
    [0.00001, 0.67200, 0.05085],
    [-0.00455, 0.67200, 0.04814],
    [-0.00858, 0.67200, 0.04486],
    [-0.01208, 0.67200, 0.04129],
    [-0.01490, 0.67200, 0.03726],
    [-0.01714, 0.67200, 0.03315],
    [-0.01915, 0.67200, 0.02945],
    [-0.02074, 0.67200, 0.02578],
    [-0.02204, 0.67200, 0.02224],
    [-0.02316, 0.67200, 0.01885],
    [-0.02414, 0.67200, 0.01558],
    [-0.02495, 0.67200, 0.01243],
    [-0.02559, 0.67200, 0.00930],
    [-0.02606, 0.67200, 0.00618],
    [-0.02636, 0.67200, 0.00309],
  ],
  [
    [-0.02891, 0.68000, 0.00000],
    [-0.02883, 0.68000, -0.00333],
    [-0.02856, 0.68000, -0.00669],
    [-0.02815, 0.68000, -0.01006],
    [-0.02749, 0.68000, -0.01347],
    [-0.02674, 0.68000, -0.01699],
    [-0.02584, 0.68000, -0.02062],
    [-0.02464, 0.68000, -0.02434],
    [-0.02303, 0.68000, -0.02807],
    [-0.02119, 0.68000, -0.03196],
    [-0.01897, 0.68000, -0.03590],
    [-0.01613, 0.68000, -0.03955],
    [-0.01294, 0.68000, -0.04334],
    [-0.00916, 0.68000, -0.04672],
    [-0.00486, 0.68000, -0.04966],
    [-0.00014, 0.68000, -0.05234],
    [0.00500, 0.68000, -0.05464],
    [0.01057, 0.68000, -0.05650],
    [0.01701, 0.68000, -0.05772],
    [0.02304, 0.68000, -0.05780],
    [0.02917, 0.68000, -0.05701],
    [0.03514, 0.68000, -0.05522],
    [0.04095, 0.68000, -0.05268],
    [0.04666, 0.68000, -0.04966],
    [0.05189, 0.68000, -0.04582],
    [0.05661, 0.68000, -0.04136],
    [0.06005, 0.68000, -0.03595],
    [0.06327, 0.68000, -0.03053],
    [0.06512, 0.68000, -0.02456],
    [0.06630, 0.68000, -0.01849],
    [0.06708, 0.68000, -0.01239],
    [0.06782, 0.68000, -0.00624],
    [0.06817, 0.68000, -0.00000],
    [0.06776, 0.68000, 0.00624],
    [0.06732, 0.68000, 0.01243],
    [0.06638, 0.68000, 0.01851],
    [0.06493, 0.68000, 0.02448],
    [0.06273, 0.68000, 0.03024],
    [0.05963, 0.68000, 0.03566],
    [0.05564, 0.68000, 0.04054],
    [0.05085, 0.68000, 0.04474],
    [0.04567, 0.68000, 0.04839],
    [0.04007, 0.68000, 0.05125],
    [0.03427, 0.68000, 0.05341],
    [0.02835, 0.68000, 0.05480],
    [0.02244, 0.68000, 0.05544],
    [0.01667, 0.68000, 0.05551],
    [0.01042, 0.68000, 0.05499],
    [0.00500, 0.68000, 0.05363],
    [-0.00008, 0.68000, 0.05172],
    [-0.00475, 0.68000, 0.04914],
    [-0.00892, 0.68000, 0.04594],
    [-0.01254, 0.68000, 0.04238],
    [-0.01554, 0.68000, 0.03845],
    [-0.01805, 0.68000, 0.03451],
    [-0.02034, 0.68000, 0.03090],
    [-0.02226, 0.68000, 0.02729],
    [-0.02385, 0.68000, 0.02371],
    [-0.02518, 0.68000, 0.02018],
    [-0.02628, 0.68000, 0.01672],
    [-0.02717, 0.68000, 0.01334],
    [-0.02789, 0.68000, 0.00999],
    [-0.02842, 0.68000, 0.00665],
    [-0.02876, 0.68000, 0.00333],
  ],
  [
    [-0.03004, 0.68800, 0.00000],
    [-0.03005, 0.68800, -0.00345],
    [-0.02994, 0.68800, -0.00696],
    [-0.02980, 0.68800, -0.01056],
    [-0.02956, 0.68800, -0.01432],
    [-0.02921, 0.68800, -0.01830],
    [-0.02852, 0.68800, -0.02240],
    [-0.02728, 0.68800, -0.02650],
    [-0.02544, 0.68800, -0.03046],
    [-0.02318, 0.68800, -0.03437],
    [-0.02049, 0.68800, -0.03817],
    [-0.01724, 0.68800, -0.04162],
    [-0.01364, 0.68800, -0.04500],
    [-0.00955, 0.68800, -0.04799],
    [-0.00506, 0.68800, -0.05061],
    [-0.00022, 0.68800, -0.05308],
    [0.00500, 0.68800, -0.05541],
    [0.01066, 0.68800, -0.05746],
    [0.01769, 0.68800, -0.05886],
    [0.02388, 0.68800, -0.05913],
    [0.03020, 0.68800, -0.05842],
    [0.03649, 0.68800, -0.05674],
    [0.04269, 0.68800, -0.05433],
    [0.04887, 0.68800, -0.05139],
    [0.05470, 0.68800, -0.04766],
    [0.06003, 0.68800, -0.04318],
    [0.06405, 0.68800, -0.03771],
    [0.06709, 0.68800, -0.03186],
    [0.06843, 0.68800, -0.02551],
    [0.06883, 0.68800, -0.01911],
    [0.06890, 0.68800, -0.01278],
    [0.06909, 0.68800, -0.00644],
    [0.06924, 0.68800, -0.00000],
    [0.06919, 0.68800, 0.00645],
    [0.06928, 0.68800, 0.01285],
    [0.06910, 0.68800, 0.01919],
    [0.06837, 0.68800, 0.02548],
    [0.06663, 0.68800, 0.03162],
    [0.06351, 0.68800, 0.03733],
    [0.05903, 0.68800, 0.04231],
    [0.05360, 0.68800, 0.04644],
    [0.04780, 0.68800, 0.04992],
    [0.04178, 0.68800, 0.05272],
    [0.03568, 0.68800, 0.05490],
    [0.02953, 0.68800, 0.05635],
    [0.02343, 0.68800, 0.05701],
    [0.01747, 0.68800, 0.05695],
    [0.01054, 0.68800, 0.05619],
    [0.00500, 0.68800, 0.05469],
    [-0.00019, 0.68800, 0.05280],
    [-0.00503, 0.68800, 0.05046],
    [-0.00942, 0.68800, 0.04757],
    [-0.01330, 0.68800, 0.04421],
    [-0.01660, 0.68800, 0.04042],
    [-0.01941, 0.68800, 0.03654],
    [-0.02194, 0.68800, 0.03283],
    [-0.02407, 0.68800, 0.02908],
    [-0.02576, 0.68800, 0.02526],
    [-0.02700, 0.68800, 0.02140],
    [-0.02789, 0.68800, 0.01758],
    [-0.02855, 0.68800, 0.01391],
    [-0.02910, 0.68800, 0.01035],
    [-0.02954, 0.68800, 0.00687],
    [-0.02986, 0.68800, 0.00344],
  ],
  [
    [-0.03127, 0.69600, 0.00000],
    [-0.03139, 0.69600, -0.00358],
    [-0.03148, 0.69600, -0.00726],
    [-0.03168, 0.69600, -0.01113],
    [-0.03197, 0.69600, -0.01532],
    [-0.03216, 0.69600, -0.01987],
    [-0.03185, 0.69600, -0.02462],
    [-0.03073, 0.69600, -0.02933],
    [-0.02880, 0.69600, -0.03380],
    [-0.02622, 0.69600, -0.03805],
    [-0.02308, 0.69600, -0.04203],
    [-0.01937, 0.69600, -0.04559],
    [-0.01520, 0.69600, -0.04876],
    [-0.01059, 0.69600, -0.05142],
    [-0.00567, 0.69600, -0.05367],
    [-0.00049, 0.69600, -0.05580],
    [0.00500, 0.69600, -0.05798],
    [0.01092, 0.69600, -0.06005],
    [0.01899, 0.69600, -0.06151],
    [0.02547, 0.69600, -0.06198],
    [0.03223, 0.69600, -0.06149],
    [0.03914, 0.69600, -0.06011],
    [0.04618, 0.69600, -0.05799],
    [0.05333, 0.69600, -0.05518],
    [0.06038, 0.69600, -0.05146],
    [0.06690, 0.69600, -0.04670],
    [0.07198, 0.69600, -0.04078],
    [0.07485, 0.69600, -0.03409],
    [0.07500, 0.69600, -0.02697],
    [0.07568, 0.69600, -0.02058],
    [0.07478, 0.69600, -0.01383],
    [0.07362, 0.69600, -0.00695],
    [0.07310, 0.69600, -0.00000],
    [0.07359, 0.69600, 0.00695],
    [0.07478, 0.69600, 0.01383],
    [0.07563, 0.69600, 0.02056],
    [0.07532, 0.69600, 0.02709],
    [0.07463, 0.69600, 0.03397],
    [0.07147, 0.69600, 0.04041],
    [0.06615, 0.69600, 0.04597],
    [0.05961, 0.69600, 0.05046],
    [0.05265, 0.69600, 0.05402],
    [0.04562, 0.69600, 0.05677],
    [0.03869, 0.69600, 0.05878],
    [0.03189, 0.69600, 0.06003],
    [0.02529, 0.69600, 0.06049],
    [0.01897, 0.69600, 0.06015],
    [0.01081, 0.69600, 0.05902],
    [0.00500, 0.69600, 0.05728],
    [-0.00045, 0.69600, 0.05533],
    [-0.00558, 0.69600, 0.05323],
    [-0.01039, 0.69600, 0.05076],
    [-0.01476, 0.69600, 0.04773],
    [-0.01856, 0.69600, 0.04408],
    [-0.02178, 0.69600, 0.04008],
    [-0.02451, 0.69600, 0.03597],
    [-0.02677, 0.69600, 0.03177],
    [-0.02849, 0.69600, 0.02749],
    [-0.02958, 0.69600, 0.02311],
    [-0.03011, 0.69600, 0.01877],
    [-0.03032, 0.69600, 0.01463],
    [-0.03050, 0.69600, 0.01077],
    [-0.03075, 0.69600, 0.00711],
    [-0.03105, 0.69600, 0.00355],
  ],
  [
    [-0.03305, 0.70400, -0.00000],
    [-0.03321, 0.70400, -0.00376],
    [-0.03341, 0.70400, -0.00764],
    [-0.03383, 0.70400, -0.01178],
    [-0.03445, 0.70400, -0.01634],
    [-0.03492, 0.70400, -0.02134],
    [-0.03473, 0.70400, -0.02654],
    [-0.03357, 0.70400, -0.03166],
    [-0.03152, 0.70400, -0.03652],
    [-0.02873, 0.70400, -0.04110],
    [-0.02532, 0.70400, -0.04537],
    [-0.02129, 0.70400, -0.04919],
    [-0.01670, 0.70400, -0.05239],
    [-0.01167, 0.70400, -0.05495],
    [-0.00635, 0.70400, -0.05705],
    [-0.00082, 0.70400, -0.05905],
    [0.00500, 0.70400, -0.06117],
    [0.01122, 0.70400, -0.06320],
    [0.01985, 0.70400, -0.06471],
    [0.02668, 0.70400, -0.06547],
    [0.03394, 0.70400, -0.06551],
    [0.04160, 0.70400, -0.06482],
    [0.04959, 0.70400, -0.06325],
    [0.05778, 0.70400, -0.06061],
    [0.06598, 0.70400, -0.05667],
    [0.07377, 0.70400, -0.05127],
    [0.08021, 0.70400, -0.04451],
    [0.08365, 0.70400, -0.03680],
    [0.08500, 0.70400, -0.02954],
    [0.08442, 0.70400, -0.02241],
    [0.08188, 0.70400, -0.01506],
    [0.07898, 0.70400, -0.00757],
    [0.07769, 0.70400, 0.00000],
    [0.07898, 0.70400, 0.00757],
    [0.08188, 0.70400, 0.01506],
    [0.08442, 0.70400, 0.02241],
    [0.08500, 0.70400, 0.02954],
    [0.08335, 0.70400, 0.03664],
    [0.07971, 0.70400, 0.04409],
    [0.07324, 0.70400, 0.05066],
    [0.06551, 0.70400, 0.05594],
    [0.05738, 0.70400, 0.05984],
    [0.04926, 0.70400, 0.06246],
    [0.04135, 0.70400, 0.06396],
    [0.03375, 0.70400, 0.06453],
    [0.02659, 0.70400, 0.06440],
    [0.01989, 0.70400, 0.06366],
    [0.01113, 0.70400, 0.06228],
    [0.00500, 0.70400, 0.06038],
    [-0.00074, 0.70400, 0.05832],
    [-0.00619, 0.70400, 0.05626],
    [-0.01138, 0.70400, 0.05400],
    [-0.01619, 0.70400, 0.05115],
    [-0.02043, 0.70400, 0.04758],
    [-0.02401, 0.70400, 0.04341],
    [-0.02695, 0.70400, 0.03893],
    [-0.02933, 0.70400, 0.03433],
    [-0.03115, 0.70400, 0.02967],
    [-0.03227, 0.70400, 0.02490],
    [-0.03264, 0.70400, 0.02012],
    [-0.03254, 0.70400, 0.01555],
    [-0.03241, 0.70400, 0.01135],
    [-0.03251, 0.70400, 0.00746],
    [-0.03279, 0.70400, 0.00372],
  ],
  [
    [-0.03434, 0.71200, -0.00000],
    [-0.03443, 0.71200, -0.00388],
    [-0.03457, 0.71200, -0.00787],
    [-0.03501, 0.71200, -0.01214],
    [-0.03570, 0.71200, -0.01686],
    [-0.03623, 0.71200, -0.02204],
    [-0.03606, 0.71200, -0.02744],
    [-0.03493, 0.71200, -0.03277],
    [-0.03288, 0.71200, -0.03788],
    [-0.03007, 0.71200, -0.04274],
    [-0.02658, 0.71200, -0.04726],
    [-0.02241, 0.71200, -0.05129],
    [-0.01764, 0.71200, -0.05467],
    [-0.01240, 0.71200, -0.05737],
    [-0.00686, 0.71200, -0.05963],
    [-0.00109, 0.71200, -0.06179],
    [0.00500, 0.71200, -0.06402],
    [0.01151, 0.71200, -0.06609],
    [0.02041, 0.71200, -0.06770],
    [0.02756, 0.71200, -0.06877],
    [0.03530, 0.71200, -0.06933],
    [0.04358, 0.71200, -0.06917],
    [0.05227, 0.71200, -0.06792],
    [0.06118, 0.71200, -0.06529],
    [0.07012, 0.71200, -0.06107],
    [0.07896, 0.71200, -0.05515],
    [0.08700, 0.71200, -0.04774],
    [0.09210, 0.71200, -0.03938],
    [0.09469, 0.71200, -0.03180],
    [0.09350, 0.71200, -0.02412],
    [0.08911, 0.71200, -0.01621],
    [0.08408, 0.71200, -0.00814],
    [0.08183, 0.71200, 0.00000],
    [0.08408, 0.71200, 0.00814],
    [0.08911, 0.71200, 0.01621],
    [0.09350, 0.71200, 0.02412],
    [0.09469, 0.71200, 0.03180],
    [0.09160, 0.71200, 0.03909],
    [0.08652, 0.71200, 0.04728],
    [0.07852, 0.71200, 0.05454],
    [0.06970, 0.71200, 0.06036],
    [0.06076, 0.71200, 0.06451],
    [0.05189, 0.71200, 0.06702],
    [0.04324, 0.71200, 0.06808],
    [0.03504, 0.71200, 0.06804],
    [0.02746, 0.71200, 0.06735],
    [0.02049, 0.71200, 0.06626],
    [0.01138, 0.71200, 0.06476],
    [0.00500, 0.71200, 0.06286],
    [-0.00098, 0.71200, 0.06074],
    [-0.00666, 0.71200, 0.05860],
    [-0.01208, 0.71200, 0.05631],
    [-0.01715, 0.71200, 0.05347],
    [-0.02166, 0.71200, 0.04987],
    [-0.02547, 0.71200, 0.04560],
    [-0.02859, 0.71200, 0.04093],
    [-0.03107, 0.71200, 0.03607],
    [-0.03293, 0.71200, 0.03113],
    [-0.03404, 0.71200, 0.02609],
    [-0.03437, 0.71200, 0.02104],
    [-0.03415, 0.71200, 0.01622],
    [-0.03389, 0.71200, 0.01180],
    [-0.03390, 0.71200, 0.00774],
    [-0.03413, 0.71200, 0.00385],
  ],
  [
    [-0.03615, 0.72000, -0.00000],
    [-0.03608, 0.72000, -0.00405],
    [-0.03609, 0.72000, -0.00817],
    [-0.03646, 0.72000, -0.01258],
    [-0.03712, 0.72000, -0.01745],
    [-0.03763, 0.72000, -0.02278],
    [-0.03748, 0.72000, -0.02838],
    [-0.03644, 0.72000, -0.03401],
    [-0.03450, 0.72000, -0.03950],
    [-0.03172, 0.72000, -0.04475],
    [-0.02816, 0.72000, -0.04962],
    [-0.02386, 0.72000, -0.05398],
    [-0.01889, 0.72000, -0.05768],
    [-0.01340, 0.72000, -0.06067],
    [-0.00756, 0.72000, -0.06312],
    [-0.00144, 0.72000, -0.06538],
    [0.00500, 0.72000, -0.06757],
    [0.01185, 0.72000, -0.06953],
    [0.02066, 0.72000, -0.07111],
    [0.02822, 0.72000, -0.07233],
    [0.03644, 0.72000, -0.07314],
    [0.04525, 0.72000, -0.07319],
    [0.05444, 0.72000, -0.07199],
    [0.06375, 0.72000, -0.06921],
    [0.07305, 0.72000, -0.06466],
    [0.08244, 0.72000, -0.05835],
    [0.09178, 0.72000, -0.05054],
    [0.09890, 0.72000, -0.04179],
    [0.10269, 0.72000, -0.03371],
    [0.10143, 0.72000, -0.02557],
    [0.09558, 0.72000, -0.01718],
    [0.08863, 0.72000, -0.00863],
    [0.08546, 0.72000, 0.00000],
    [0.08863, 0.72000, 0.00863],
    [0.09558, 0.72000, 0.01718],
    [0.10143, 0.72000, 0.02557],
    [0.10269, 0.72000, 0.03371],
    [0.09853, 0.72000, 0.04154],
    [0.09142, 0.72000, 0.05012],
    [0.08206, 0.72000, 0.05775],
    [0.07257, 0.72000, 0.06388],
    [0.06318, 0.72000, 0.06818],
    [0.05381, 0.72000, 0.07063],
    [0.04463, 0.72000, 0.07143],
    [0.03597, 0.72000, 0.07106],
    [0.02800, 0.72000, 0.07009],
    [0.02074, 0.72000, 0.06889],
    [0.01165, 0.72000, 0.06750],
    [0.00500, 0.72000, 0.06583],
    [-0.00130, 0.72000, 0.06395],
    [-0.00732, 0.72000, 0.06196],
    [-0.01310, 0.72000, 0.05968],
    [-0.01851, 0.72000, 0.05675],
    [-0.02332, 0.72000, 0.05297],
    [-0.02740, 0.72000, 0.04849],
    [-0.03074, 0.72000, 0.04355],
    [-0.03335, 0.72000, 0.03835],
    [-0.03524, 0.72000, 0.03302],
    [-0.03634, 0.72000, 0.02762],
    [-0.03666, 0.72000, 0.02227],
    [-0.03643, 0.72000, 0.01716],
    [-0.03607, 0.72000, 0.01246],
    [-0.03596, 0.72000, 0.00815],
    [-0.03607, 0.72000, 0.00405],
  ],
  [
    [-0.03821, 0.72800, -0.00000],
    [-0.03806, 0.72800, -0.00424],
    [-0.03805, 0.72800, -0.00856],
    [-0.03846, 0.72800, -0.01318],
    [-0.03912, 0.72800, -0.01828],
    [-0.03955, 0.72800, -0.02381],
    [-0.03932, 0.72800, -0.02961],
    [-0.03828, 0.72800, -0.03552],
    [-0.03642, 0.72800, -0.04142],
    [-0.03371, 0.72800, -0.04717],
    [-0.03016, 0.72800, -0.05262],
    [-0.02579, 0.72800, -0.05760],
    [-0.02062, 0.72800, -0.06185],
    [-0.01476, 0.72800, -0.06516],
    [-0.00845, 0.72800, -0.06760],
    [-0.00185, 0.72800, -0.06956],
    [0.00500, 0.72800, -0.07132],
    [0.01218, 0.72800, -0.07289],
    [0.02057, 0.72800, -0.07422],
    [0.02854, 0.72800, -0.07536],
    [0.03716, 0.72800, -0.07619],
    [0.04635, 0.72800, -0.07626],
    [0.05584, 0.72800, -0.07502],
    [0.06522, 0.72800, -0.07202],
    [0.07423, 0.72800, -0.06712],
    [0.08302, 0.72800, -0.06046],
    [0.09168, 0.72800, -0.05239],
    [0.09874, 0.72800, -0.04340],
    [0.10326, 0.72800, -0.03503],
    [0.10303, 0.72800, -0.02658],
    [0.09792, 0.72800, -0.01786],
    [0.09107, 0.72800, -0.00897],
    [0.08778, 0.72800, 0.00000],
    [0.09107, 0.72800, 0.00897],
    [0.09792, 0.72800, 0.01786],
    [0.10303, 0.72800, 0.02658],
    [0.10326, 0.72800, 0.03503],
    [0.09849, 0.72800, 0.04324],
    [0.09135, 0.72800, 0.05204],
    [0.08257, 0.72800, 0.05988],
    [0.07359, 0.72800, 0.06624],
    [0.06437, 0.72800, 0.07072],
    [0.05485, 0.72800, 0.07320],
    [0.04537, 0.72800, 0.07395],
    [0.03637, 0.72800, 0.07359],
    [0.02807, 0.72800, 0.07277],
    [0.02043, 0.72800, 0.07184],
    [0.01198, 0.72800, 0.07084],
    [0.00500, 0.72800, 0.06964],
    [-0.00172, 0.72800, 0.06822],
    [-0.00824, 0.72800, 0.06657],
    [-0.01453, 0.72800, 0.06437],
    [-0.02035, 0.72800, 0.06121],
    [-0.02545, 0.72800, 0.05697],
    [-0.02972, 0.72800, 0.05196],
    [-0.03316, 0.72800, 0.04650],
    [-0.03581, 0.72800, 0.04081],
    [-0.03770, 0.72800, 0.03504],
    [-0.03885, 0.72800, 0.02930],
    [-0.03926, 0.72800, 0.02366],
    [-0.03907, 0.72800, 0.01825],
    [-0.03862, 0.72800, 0.01323],
    [-0.03832, 0.72800, 0.00862],
    [-0.03826, 0.72800, 0.00426],
  ],
  [
    [-0.03986, 0.73600, -0.00000],
    [-0.03978, 0.73600, -0.00441],
    [-0.03990, 0.73600, -0.00893],
    [-0.04043, 0.73600, -0.01378],
    [-0.04115, 0.73600, -0.01912],
    [-0.04156, 0.73600, -0.02489],
    [-0.04128, 0.73600, -0.03093],
    [-0.04025, 0.73600, -0.03713],
    [-0.03846, 0.73600, -0.04346],
    [-0.03588, 0.73600, -0.04981],
    [-0.03245, 0.73600, -0.05604],
    [-0.02806, 0.73600, -0.06185],
    [-0.02263, 0.73600, -0.06670],
    [-0.01629, 0.73600, -0.07017],
    [-0.00939, 0.73600, -0.07235],
    [-0.00226, 0.73600, -0.07376],
    [0.00500, 0.73600, -0.07483],
    [0.01245, 0.73600, -0.07569],
    [0.02075, 0.73600, -0.07646],
    [0.02890, 0.73600, -0.07723],
    [0.03768, 0.73600, -0.07786],
    [0.04704, 0.73600, -0.07785],
    [0.05665, 0.73600, -0.07651],
    [0.06607, 0.73600, -0.07337],
    [0.07498, 0.73600, -0.06827],
    [0.08355, 0.73600, -0.06142],
    [0.09198, 0.73600, -0.05321],
    [0.09897, 0.73600, -0.04408],
    [0.10388, 0.73600, -0.03563],
    [0.10412, 0.73600, -0.02703],
    [0.09953, 0.73600, -0.01817],
    [0.09306, 0.73600, -0.00913],
    [0.08990, 0.73600, 0.00000],
    [0.09306, 0.73600, 0.00913],
    [0.09953, 0.73600, 0.01817],
    [0.10412, 0.73600, 0.02703],
    [0.10388, 0.73600, 0.03563],
    [0.09875, 0.73600, 0.04393],
    [0.09162, 0.73600, 0.05284],
    [0.08303, 0.73600, 0.06080],
    [0.07422, 0.73600, 0.06728],
    [0.06502, 0.73600, 0.07184],
    [0.05543, 0.73600, 0.07437],
    [0.04586, 0.73600, 0.07522],
    [0.03677, 0.73600, 0.07511],
    [0.02836, 0.73600, 0.07471],
    [0.02053, 0.73600, 0.07438],
    [0.01229, 0.73600, 0.07404],
    [0.00500, 0.73600, 0.07350],
    [-0.00216, 0.73600, 0.07269],
    [-0.00922, 0.73600, 0.07149],
    [-0.01609, 0.73600, 0.06953],
    [-0.02244, 0.73600, 0.06626],
    [-0.02790, 0.73600, 0.06155],
    [-0.03228, 0.73600, 0.05579],
    [-0.03564, 0.73600, 0.04952],
    [-0.03814, 0.73600, 0.04314],
    [-0.03990, 0.73600, 0.03685],
    [-0.04100, 0.73600, 0.03073],
    [-0.04140, 0.73600, 0.02480],
    [-0.04115, 0.73600, 0.01912],
    [-0.04058, 0.73600, 0.01383],
    [-0.04012, 0.73600, 0.00897],
    [-0.03994, 0.73600, 0.00443],
  ],
  [
    [-0.04116, 0.74400, -0.00000],
    [-0.04116, 0.74400, -0.00455],
    [-0.04138, 0.74400, -0.00923],
    [-0.04197, 0.74400, -0.01425],
    [-0.04276, 0.74400, -0.01978],
    [-0.04327, 0.74400, -0.02580],
    [-0.04310, 0.74400, -0.03214],
    [-0.04217, 0.74400, -0.03871],
    [-0.04050, 0.74400, -0.04550],
    [-0.03808, 0.74400, -0.05250],
    [-0.03480, 0.74400, -0.05956],
    [-0.03038, 0.74400, -0.06619],
    [-0.02465, 0.74400, -0.07158],
    [-0.01780, 0.74400, -0.07515],
    [-0.01033, 0.74400, -0.07708],
    [-0.00268, 0.74400, -0.07799],
    [0.00500, 0.74400, -0.07832],
    [0.01271, 0.74400, -0.07824],
    [0.02085, 0.74400, -0.07799],
    [0.02897, 0.74400, -0.07786],
    [0.03762, 0.74400, -0.07792],
    [0.04687, 0.74400, -0.07766],
    [0.05644, 0.74400, -0.07632],
    [0.06581, 0.74400, -0.07323],
    [0.07459, 0.74400, -0.06816],
    [0.08276, 0.74400, -0.06129],
    [0.09045, 0.74400, -0.05301],
    [0.09645, 0.74400, -0.04379],
    [0.10121, 0.74400, -0.03549],
    [0.10189, 0.74400, -0.02692],
    [0.09852, 0.74400, -0.01809],
    [0.09348, 0.74400, -0.00909],
    [0.09100, 0.74400, 0.00000],
    [0.09348, 0.74400, 0.00909],
    [0.09852, 0.74400, 0.01809],
    [0.10189, 0.74400, 0.02692],
    [0.10121, 0.74400, 0.03549],
    [0.09610, 0.74400, 0.04357],
    [0.08989, 0.74400, 0.05251],
    [0.08206, 0.74400, 0.06052],
    [0.07367, 0.74400, 0.06703],
    [0.06465, 0.74400, 0.07158],
    [0.05516, 0.74400, 0.07413],
    [0.04572, 0.74400, 0.07517],
    [0.03677, 0.74400, 0.07548],
    [0.02848, 0.74400, 0.07580],
    [0.02063, 0.74400, 0.07638],
    [0.01258, 0.74400, 0.07701],
    [0.00500, 0.74400, 0.07733],
    [-0.00260, 0.74400, 0.07716],
    [-0.01020, 0.74400, 0.07641],
    [-0.01766, 0.74400, 0.07469],
    [-0.02458, 0.74400, 0.07141],
    [-0.03045, 0.74400, 0.06632],
    [-0.03497, 0.74400, 0.05982],
    [-0.03820, 0.74400, 0.05264],
    [-0.04043, 0.74400, 0.04543],
    [-0.04195, 0.74400, 0.03853],
    [-0.04284, 0.74400, 0.03197],
    [-0.04306, 0.74400, 0.02569],
    [-0.04266, 0.74400, 0.01974],
    [-0.04197, 0.74400, 0.01425],
    [-0.04143, 0.74400, 0.00924],
    [-0.04121, 0.74400, 0.00455],
  ],
  [
    [-0.04268, 0.75200, -0.00000],
    [-0.04266, 0.75200, -0.00469],
    [-0.04281, 0.75200, -0.00951],
    [-0.04334, 0.75200, -0.01466],
    [-0.04414, 0.75200, -0.02035],
    [-0.04474, 0.75200, -0.02659],
    [-0.04470, 0.75200, -0.03321],
    [-0.04389, 0.75200, -0.04012],
    [-0.04238, 0.75200, -0.04738],
    [-0.04019, 0.75200, -0.05507],
    [-0.03708, 0.75200, -0.06298],
    [-0.03264, 0.75200, -0.07042],
    [-0.02666, 0.75200, -0.07644],
    [-0.01940, 0.75200, -0.08043],
    [-0.01141, 0.75200, -0.08250],
    [-0.00319, 0.75200, -0.08314],
    [0.00500, 0.75200, -0.08271],
    [0.01302, 0.75200, -0.08141],
    [0.02103, 0.75200, -0.07964],
    [0.02891, 0.75200, -0.07800],
    [0.03715, 0.75200, -0.07691],
    [0.04601, 0.75200, -0.07611],
    [0.05532, 0.75200, -0.07467],
    [0.06445, 0.75200, -0.07165],
    [0.07287, 0.75200, -0.06663],
    [0.08036, 0.75200, -0.05974],
    [0.08680, 0.75200, -0.05142],
    [0.09108, 0.75200, -0.04222],
    [0.09562, 0.75200, -0.03446],
    [0.09663, 0.75200, -0.02614],
    [0.09473, 0.75200, -0.01757],
    [0.09159, 0.75200, -0.00883],
    [0.09001, 0.75200, 0.00000],
    [0.09159, 0.75200, 0.00883],
    [0.09473, 0.75200, 0.01757],
    [0.09663, 0.75200, 0.02614],
    [0.09562, 0.75200, 0.03446],
    [0.09067, 0.75200, 0.04198],
    [0.08608, 0.75200, 0.05082],
    [0.07945, 0.75200, 0.05880],
    [0.07170, 0.75200, 0.06525],
    [0.06308, 0.75200, 0.06976],
    [0.05395, 0.75200, 0.07239],
    [0.04492, 0.75200, 0.07380],
    [0.03643, 0.75200, 0.07492],
    [0.02851, 0.75200, 0.07645],
    [0.02084, 0.75200, 0.07849],
    [0.01293, 0.75200, 0.08053],
    [0.00500, 0.75200, 0.08197],
    [-0.00313, 0.75200, 0.08250],
    [-0.01131, 0.75200, 0.08198],
    [-0.01930, 0.75200, 0.08010],
    [-0.02664, 0.75200, 0.07640],
    [-0.03279, 0.75200, 0.07069],
    [-0.03737, 0.75200, 0.06341],
    [-0.04047, 0.75200, 0.05541],
    [-0.04249, 0.75200, 0.04749],
    [-0.04379, 0.75200, 0.04004],
    [-0.04450, 0.75200, 0.03307],
    [-0.04457, 0.75200, 0.02650],
    [-0.04410, 0.75200, 0.02034],
    [-0.04341, 0.75200, 0.01469],
    [-0.04290, 0.75200, 0.00953],
    [-0.04271, 0.75200, 0.00470],
  ],
  [
    [-0.04427, 0.76000, -0.00000],
    [-0.04424, 0.76000, -0.00485],
    [-0.04436, 0.76000, -0.00982],
    [-0.04487, 0.76000, -0.01513],
    [-0.04567, 0.76000, -0.02099],
    [-0.04626, 0.76000, -0.02740],
    [-0.04618, 0.76000, -0.03420],
    [-0.04534, 0.76000, -0.04132],
    [-0.04394, 0.76000, -0.04894],
    [-0.04202, 0.76000, -0.05730],
    [-0.03920, 0.76000, -0.06616],
    [-0.03490, 0.76000, -0.07466],
    [-0.02883, 0.76000, -0.08168],
    [-0.02124, 0.76000, -0.08651],
    [-0.01271, 0.76000, -0.08904],
    [-0.00382, 0.76000, -0.08958],
    [0.00500, 0.76000, -0.08838],
    [0.01344, 0.76000, -0.08571],
    [0.02141, 0.76000, -0.08210],
    [0.02894, 0.76000, -0.07846],
    [0.03654, 0.76000, -0.07560],
    [0.04464, 0.76000, -0.07357],
    [0.05319, 0.76000, -0.07149],
    [0.06161, 0.76000, -0.06820],
    [0.06923, 0.76000, -0.06307],
    [0.07568, 0.76000, -0.05620],
    [0.08058, 0.76000, -0.04805],
    [0.08307, 0.76000, -0.03920],
    [0.08740, 0.76000, -0.03234],
    [0.08848, 0.76000, -0.02453],
    [0.08776, 0.76000, -0.01649],
    [0.08625, 0.76000, -0.00828],
    [0.08548, 0.76000, 0.00000],
    [0.08625, 0.76000, 0.00828],
    [0.08776, 0.76000, 0.01649],
    [0.08848, 0.76000, 0.02453],
    [0.08740, 0.76000, 0.03234],
    [0.08292, 0.76000, 0.03912],
    [0.08001, 0.76000, 0.04762],
    [0.07477, 0.76000, 0.05534],
    [0.06797, 0.76000, 0.06162],
    [0.06010, 0.76000, 0.06613],
    [0.05175, 0.76000, 0.06912],
    [0.04359, 0.76000, 0.07141],
    [0.03594, 0.76000, 0.07399],
    [0.02864, 0.76000, 0.07738],
    [0.02127, 0.76000, 0.08135],
    [0.01338, 0.76000, 0.08508],
    [0.00500, 0.76000, 0.08778],
    [-0.00377, 0.76000, 0.08900],
    [-0.01261, 0.76000, 0.08853],
    [-0.02113, 0.76000, 0.08613],
    [-0.02877, 0.76000, 0.08152],
    [-0.03498, 0.76000, 0.07479],
    [-0.03948, 0.76000, 0.06657],
    [-0.04245, 0.76000, 0.05782],
    [-0.04433, 0.76000, 0.04933],
    [-0.04551, 0.76000, 0.04145],
    [-0.04614, 0.76000, 0.03417],
    [-0.04619, 0.76000, 0.02736],
    [-0.04574, 0.76000, 0.02102],
    [-0.04508, 0.76000, 0.01519],
    [-0.04457, 0.76000, 0.00986],
    [-0.04434, 0.76000, 0.00486],
  ],
  [
    [-0.04537, 0.76800, -0.00000],
    [-0.04541, 0.76800, -0.00496],
    [-0.04564, 0.76800, -0.01007],
    [-0.04621, 0.76800, -0.01554],
    [-0.04701, 0.76800, -0.02154],
    [-0.04755, 0.76800, -0.02809],
    [-0.04738, 0.76800, -0.03500],
    [-0.04649, 0.76800, -0.04226],
    [-0.04516, 0.76800, -0.05016],
    [-0.04345, 0.76800, -0.05904],
    [-0.04091, 0.76800, -0.06871],
    [-0.03681, 0.76800, -0.07822],
    [-0.03073, 0.76800, -0.08627],
    [-0.02288, 0.76800, -0.09191],
    [-0.01388, 0.76800, -0.09491],
    [-0.00440, 0.76800, -0.09548],
    [0.00500, 0.76800, -0.09386],
    [0.01389, 0.76800, -0.09026],
    [0.02195, 0.76800, -0.08513],
    [0.02917, 0.76800, -0.07944],
    [0.03593, 0.76800, -0.07431],
    [0.04281, 0.76800, -0.07023],
    [0.04997, 0.76800, -0.06666],
    [0.05700, 0.76800, -0.06253],
    [0.06328, 0.76800, -0.05716],
    [0.06830, 0.76800, -0.05049],
    [0.07160, 0.76800, -0.04287],
    [0.07277, 0.76800, -0.03482],
    [0.07851, 0.76800, -0.02949],
    [0.08014, 0.76800, -0.02237],
    [0.08052, 0.76800, -0.01504],
    [0.08011, 0.76800, -0.00755],
    [0.07985, 0.76800, 0.00000],
    [0.08011, 0.76800, 0.00755],
    [0.08052, 0.76800, 0.01504],
    [0.08014, 0.76800, 0.02237],
    [0.07851, 0.76800, 0.02949],
    [0.07291, 0.76800, 0.03490],
    [0.07133, 0.76800, 0.04269],
    [0.06763, 0.76800, 0.04989],
    [0.06222, 0.76800, 0.05599],
    [0.05570, 0.76800, 0.06079],
    [0.04877, 0.76800, 0.06469],
    [0.04199, 0.76800, 0.06857],
    [0.03552, 0.76800, 0.07325],
    [0.02901, 0.76800, 0.07890],
    [0.02190, 0.76800, 0.08480],
    [0.01385, 0.76800, 0.08989],
    [0.00500, 0.76800, 0.09340],
    [-0.00435, 0.76800, 0.09497],
    [-0.01378, 0.76800, 0.09442],
    [-0.02276, 0.76800, 0.09151],
    [-0.03065, 0.76800, 0.08606],
    [-0.03690, 0.76800, 0.07838],
    [-0.04134, 0.76800, 0.06935],
    [-0.04425, 0.76800, 0.06001],
    [-0.04606, 0.76800, 0.05106],
    [-0.04713, 0.76800, 0.04278],
    [-0.04762, 0.76800, 0.03516],
    [-0.04755, 0.76800, 0.02809],
    [-0.04700, 0.76800, 0.02154],
    [-0.04627, 0.76800, 0.01555],
    [-0.04569, 0.76800, 0.01008],
    [-0.04543, 0.76800, 0.00497],
  ],
  [
    [-0.04626, 0.77600, -0.00000],
    [-0.04640, 0.77600, -0.00506],
    [-0.04674, 0.77600, -0.01029],
    [-0.04732, 0.77600, -0.01587],
    [-0.04802, 0.77600, -0.02196],
    [-0.04844, 0.77600, -0.02856],
    [-0.04819, 0.77600, -0.03554],
    [-0.04729, 0.77600, -0.04292],
    [-0.04602, 0.77600, -0.05102],
    [-0.04444, 0.77600, -0.06024],
    [-0.04203, 0.77600, -0.07039],
    [-0.03801, 0.77600, -0.08046],
    [-0.03185, 0.77600, -0.08897],
    [-0.02377, 0.77600, -0.09485],
    [-0.01448, 0.77600, -0.09793],
    [-0.00471, 0.77600, -0.09862],
    [0.00500, 0.77600, -0.09718],
    [0.01421, 0.77600, -0.09354],
    [0.02246, 0.77600, -0.08772],
    [0.02943, 0.77600, -0.08044],
    [0.03533, 0.77600, -0.07301],
    [0.04074, 0.77600, -0.06648],
    [0.04605, 0.77600, -0.06085],
    [0.05111, 0.77600, -0.05543],
    [0.05552, 0.77600, -0.04962],
    [0.05889, 0.77600, -0.04328],
    [0.06101, 0.77600, -0.03657],
    [0.06191, 0.77600, -0.02981],
    [0.06799, 0.77600, -0.02571],
    [0.06973, 0.77600, -0.01950],
    [0.07077, 0.77600, -0.01311],
    [0.07125, 0.77600, -0.00659],
    [0.07138, 0.77600, 0.00000],
    [0.07125, 0.77600, 0.00659],
    [0.07077, 0.77600, 0.01311],
    [0.06973, 0.77600, 0.01950],
    [0.06799, 0.77600, 0.02571],
    [0.06135, 0.77600, 0.02952],
    [0.06044, 0.77600, 0.03619],
    [0.05823, 0.77600, 0.04271],
    [0.05467, 0.77600, 0.04873],
    [0.05015, 0.77600, 0.05419],
    [0.04519, 0.77600, 0.05948],
    [0.04016, 0.77600, 0.06534],
    [0.03505, 0.77600, 0.07230],
    [0.02933, 0.77600, 0.08010],
    [0.02242, 0.77600, 0.08751],
    [0.01419, 0.77600, 0.09326],
    [0.00500, 0.77600, 0.09679],
    [-0.00467, 0.77600, 0.09819],
    [-0.01440, 0.77600, 0.09751],
    [-0.02366, 0.77600, 0.09448],
    [-0.03177, 0.77600, 0.08877],
    [-0.03808, 0.77600, 0.08059],
    [-0.04243, 0.77600, 0.07098],
    [-0.04520, 0.77600, 0.06117],
    [-0.04692, 0.77600, 0.05192],
    [-0.04795, 0.77600, 0.04345],
    [-0.04845, 0.77600, 0.03571],
    [-0.04841, 0.77600, 0.02855],
    [-0.04789, 0.77600, 0.02191],
    [-0.04718, 0.77600, 0.01583],
    [-0.04661, 0.77600, 0.01027],
    [-0.04632, 0.77600, 0.00505],
  ],
  [
    [-0.04725, 0.78400, -0.00000],
    [-0.04743, 0.78400, -0.00516],
    [-0.04783, 0.78400, -0.01051],
    [-0.04833, 0.78400, -0.01618],
    [-0.04879, 0.78400, -0.02228],
    [-0.04898, 0.78400, -0.02885],
    [-0.04864, 0.78400, -0.03584],
    [-0.04780, 0.78400, -0.04333],
    [-0.04666, 0.78400, -0.05166],
    [-0.04519, 0.78400, -0.06115],
    [-0.04283, 0.78400, -0.07159],
    [-0.03877, 0.78400, -0.08188],
    [-0.03247, 0.78400, -0.09046],
    [-0.02419, 0.78400, -0.09623],
    [-0.01473, 0.78400, -0.09918],
    [-0.00484, 0.78400, -0.09991],
    [0.00500, 0.78400, -0.09873],
    [0.01439, 0.78400, -0.09532],
    [0.02275, 0.78400, -0.08923],
    [0.02953, 0.78400, -0.08082],
    [0.03467, 0.78400, -0.07151],
    [0.03871, 0.78400, -0.06283],
    [0.04224, 0.78400, -0.05534],
    [0.04542, 0.78400, -0.04876],
    [0.04821, 0.78400, -0.04271],
    [0.05064, 0.78400, -0.03701],
    [0.05275, 0.78400, -0.03156],
    [0.05451, 0.78400, -0.02625],
    [0.05842, 0.78400, -0.02201],
    [0.06013, 0.78400, -0.01670],
    [0.06130, 0.78400, -0.01122],
    [0.06197, 0.78400, -0.00564],
    [0.06218, 0.78400, 0.00000],
    [0.06197, 0.78400, 0.00564],
    [0.06130, 0.78400, 0.01122],
    [0.06013, 0.78400, 0.01670],
    [0.05842, 0.78400, 0.02201],
    [0.05178, 0.78400, 0.02481],
    [0.05065, 0.78400, 0.03018],
    [0.04926, 0.78400, 0.03588],
    [0.04727, 0.78400, 0.04176],
    [0.04465, 0.78400, 0.04780],
    [0.04156, 0.78400, 0.05429],
    [0.03815, 0.78400, 0.06174],
    [0.03426, 0.78400, 0.07052],
    [0.02930, 0.78400, 0.08008],
    [0.02265, 0.78400, 0.08874],
    [0.01435, 0.78400, 0.09495],
    [0.00500, 0.78400, 0.09838],
    [-0.00481, 0.78400, 0.09956],
    [-0.01466, 0.78400, 0.09884],
    [-0.02410, 0.78400, 0.09592],
    [-0.03237, 0.78400, 0.09021],
    [-0.03871, 0.78400, 0.08178],
    [-0.04291, 0.78400, 0.07170],
    [-0.04542, 0.78400, 0.06144],
    [-0.04695, 0.78400, 0.05195],
    [-0.04799, 0.78400, 0.04348],
    [-0.04865, 0.78400, 0.03585],
    [-0.04886, 0.78400, 0.02879],
    [-0.04863, 0.78400, 0.02221],
    [-0.04816, 0.78400, 0.01613],
    [-0.04770, 0.78400, 0.01048],
    [-0.04736, 0.78400, 0.00516],
  ],
  [
    [-0.04898, 0.79200, -0.00000],
    [-0.04906, 0.79200, -0.00532],
    [-0.04920, 0.79200, -0.01078],
    [-0.04928, 0.79200, -0.01647],
    [-0.04927, 0.79200, -0.02248],
    [-0.04907, 0.79200, -0.02890],
    [-0.04857, 0.79200, -0.03579],
    [-0.04780, 0.79200, -0.04333],
    [-0.04688, 0.79200, -0.05188],
    [-0.04562, 0.79200, -0.06168],
    [-0.04337, 0.79200, -0.07239],
    [-0.03927, 0.79200, -0.08282],
    [-0.03283, 0.79200, -0.09134],
    [-0.02441, 0.79200, -0.09695],
    [-0.01485, 0.79200, -0.09978],
    [-0.00490, 0.79200, -0.10049],
    [0.00500, 0.79200, -0.09933],
    [0.01443, 0.79200, -0.09579],
    [0.02274, 0.79200, -0.08919],
    [0.02921, 0.79200, -0.07980],
    [0.03371, 0.79200, -0.06926],
    [0.03679, 0.79200, -0.05935],
    [0.03914, 0.79200, -0.05089],
    [0.04123, 0.79200, -0.04393],
    [0.04348, 0.79200, -0.03828],
    [0.04613, 0.79200, -0.03359],
    [0.04906, 0.79200, -0.02933],
    [0.05186, 0.79200, -0.02497],
    [0.05406, 0.79200, -0.02029],
    [0.05557, 0.79200, -0.01534],
    [0.05645, 0.79200, -0.01025],
    [0.05679, 0.79200, -0.00511],
    [0.05657, 0.79200, 0.00000],
    [0.05571, 0.79200, 0.00501],
    [0.05584, 0.79200, 0.01012],
    [0.05467, 0.79200, 0.01507],
    [0.05302, 0.79200, 0.01986],
    [0.04667, 0.79200, 0.02222],
    [0.04468, 0.79200, 0.02641],
    [0.04311, 0.79200, 0.03112],
    [0.04171, 0.79200, 0.03651],
    [0.04023, 0.79200, 0.04270],
    [0.03844, 0.79200, 0.04983],
    [0.03616, 0.79200, 0.05816],
    [0.03318, 0.79200, 0.06796],
    [0.02888, 0.79200, 0.07869],
    [0.02259, 0.79200, 0.08845],
    [0.01439, 0.79200, 0.09535],
    [0.00500, 0.79200, 0.09902],
    [-0.00487, 0.79200, 0.10021],
    [-0.01479, 0.79200, 0.09951],
    [-0.02433, 0.79200, 0.09668],
    [-0.03273, 0.79200, 0.09108],
    [-0.03916, 0.79200, 0.08261],
    [-0.04328, 0.79200, 0.07225],
    [-0.04554, 0.79200, 0.06158],
    [-0.04679, 0.79200, 0.05179],
    [-0.04767, 0.79200, 0.04323],
    [-0.04839, 0.79200, 0.03568],
    [-0.04889, 0.79200, 0.02880],
    [-0.04911, 0.79200, 0.02241],
    [-0.04916, 0.79200, 0.01643],
    [-0.04911, 0.79200, 0.01076],
    [-0.04902, 0.79200, 0.00532],
  ],
  [
    [-0.04973, 0.80000, -0.00000],
    [-0.04971, 0.80000, -0.00539],
    [-0.04962, 0.80000, -0.01087],
    [-0.04943, 0.80000, -0.01651],
    [-0.04909, 0.80000, -0.02241],
    [-0.04858, 0.80000, -0.02864],
    [-0.04792, 0.80000, -0.03536],
    [-0.04721, 0.80000, -0.04285],
    [-0.04643, 0.80000, -0.05143],
    [-0.04528, 0.80000, -0.06127],
    [-0.04311, 0.80000, -0.07200],
    [-0.03908, 0.80000, -0.08247],
    [-0.03270, 0.80000, -0.09102],
    [-0.02431, 0.80000, -0.09661],
    [-0.01478, 0.80000, -0.09943],
    [-0.00486, 0.80000, -0.10009],
    [0.00500, 0.80000, -0.09869],
    [0.01431, 0.80000, -0.09450],
    [0.02229, 0.80000, -0.08693],
    [0.02828, 0.80000, -0.07675],
    [0.03234, 0.80000, -0.06598],
    [0.03511, 0.80000, -0.05627],
    [0.03720, 0.80000, -0.04811],
    [0.03912, 0.80000, -0.04150],
    [0.04151, 0.80000, -0.03644],
    [0.04472, 0.80000, -0.03255],
    [0.04839, 0.80000, -0.02895],
    [0.05169, 0.80000, -0.02493],
    [0.05408, 0.80000, -0.02032],
    [0.05551, 0.80000, -0.01532],
    [0.05620, 0.80000, -0.01019],
    [0.05630, 0.80000, -0.00506],
    [0.05588, 0.80000, 0.00000],
    [0.05490, 0.80000, 0.00492],
    [0.05441, 0.80000, 0.00983],
    [0.05322, 0.80000, 0.01463],
    [0.05158, 0.80000, 0.01928],
    [0.04493, 0.80000, 0.02133],
    [0.04204, 0.80000, 0.02473],
    [0.03983, 0.80000, 0.02854],
    [0.03840, 0.80000, 0.03334],
    [0.03746, 0.80000, 0.03947],
    [0.03635, 0.80000, 0.04684],
    [0.03457, 0.80000, 0.05527],
    [0.03193, 0.80000, 0.06499],
    [0.02802, 0.80000, 0.07587],
    [0.02216, 0.80000, 0.08629],
    [0.01426, 0.80000, 0.09405],
    [0.00500, 0.80000, 0.09833],
    [-0.00483, 0.80000, 0.09978],
    [-0.01472, 0.80000, 0.09913],
    [-0.02422, 0.80000, 0.09633],
    [-0.03261, 0.80000, 0.09081],
    [-0.03906, 0.80000, 0.08243],
    [-0.04319, 0.80000, 0.07212],
    [-0.04538, 0.80000, 0.06138],
    [-0.04643, 0.80000, 0.05143],
    [-0.04707, 0.80000, 0.04274],
    [-0.04771, 0.80000, 0.03522],
    [-0.04837, 0.80000, 0.02853],
    [-0.04894, 0.80000, 0.02234],
    [-0.04936, 0.80000, 0.01649],
    [-0.04961, 0.80000, 0.01086],
    [-0.04972, 0.80000, 0.00539],
  ],
  [
    [-0.04611, 0.80800, -0.00000],
    [-0.04614, 0.80800, -0.00504],
    [-0.04632, 0.80800, -0.01021],
    [-0.04656, 0.80800, -0.01564],
    [-0.04674, 0.80800, -0.02143],
    [-0.04674, 0.80800, -0.02766],
    [-0.04657, 0.80800, -0.03446],
    [-0.04628, 0.80800, -0.04209],
    [-0.04575, 0.80800, -0.05075],
    [-0.04466, 0.80800, -0.06051],
    [-0.04253, 0.80800, -0.07113],
    [-0.03864, 0.80800, -0.08164],
    [-0.03243, 0.80800, -0.09036],
    [-0.02415, 0.80800, -0.09611],
    [-0.01469, 0.80800, -0.09897],
    [-0.00480, 0.80800, -0.09952],
    [0.00500, 0.80800, -0.09768],
    [0.01412, 0.80800, -0.09259],
    [0.02170, 0.80800, -0.08394],
    [0.02722, 0.80800, -0.07324],
    [0.03110, 0.80800, -0.06301],
    [0.03413, 0.80800, -0.05448],
    [0.03661, 0.80800, -0.04730],
    [0.03879, 0.80800, -0.04115],
    [0.04129, 0.80800, -0.03627],
    [0.04465, 0.80800, -0.03252],
    [0.04850, 0.80800, -0.02906],
    [0.05189, 0.80800, -0.02506],
    [0.05425, 0.80800, -0.02040],
    [0.05557, 0.80800, -0.01534],
    [0.05614, 0.80800, -0.01017],
    [0.05612, 0.80800, -0.00504],
    [0.05558, 0.80800, 0.00000],
    [0.05454, 0.80800, 0.00488],
    [0.05427, 0.80800, 0.00980],
    [0.05309, 0.80800, 0.01459],
    [0.05144, 0.80800, 0.01923],
    [0.04464, 0.80800, 0.02118],
    [0.04132, 0.80800, 0.02426],
    [0.03869, 0.80800, 0.02764],
    [0.03719, 0.80800, 0.03217],
    [0.03644, 0.80800, 0.03828],
    [0.03544, 0.80800, 0.04553],
    [0.03353, 0.80800, 0.05335],
    [0.03074, 0.80800, 0.06215],
    [0.02700, 0.80800, 0.07253],
    [0.02158, 0.80800, 0.08337],
    [0.01407, 0.80800, 0.09214],
    [0.00500, 0.80800, 0.09729],
    [-0.00477, 0.80800, 0.09918],
    [-0.01462, 0.80800, 0.09865],
    [-0.02407, 0.80800, 0.09582],
    [-0.03239, 0.80800, 0.09027],
    [-0.03881, 0.80800, 0.08197],
    [-0.04298, 0.80800, 0.07180],
    [-0.04517, 0.80800, 0.06114],
    [-0.04604, 0.80800, 0.05104],
    [-0.04627, 0.80800, 0.04207],
    [-0.04637, 0.80800, 0.03432],
    [-0.04652, 0.80800, 0.02754],
    [-0.04661, 0.80800, 0.02138],
    [-0.04656, 0.80800, 0.01564],
    [-0.04642, 0.80800, 0.01023],
    [-0.04623, 0.80800, 0.00505],
  ]
];

function buildRingShell(rings, color, name) {
  const positions = [];
  const indices = [];
  const colors = [];
  const n = rings[0].length;
  const CX = 0.021;
  const base = color.clone ? color.clone() : new THREE.Color(color);
  const shade = base.clone().multiplyScalar(0.78); // soft cleavage / under-bust shade
  for (let r = 0; r < rings.length; r++) {
    const y = rings[r][0][1];
    for (let i = 0; i < n; i++) {
      const p = rings[r][i];
      positions.push(p[0], p[1], p[2]);
      // Gentle anime-style shading in the sternum valley and under the bust only.
      // Front is +X; left/right breasts sit at ±Z. No nipple detail.
      let t = 0;
      if (p[0] > 0.03) {
        const cleave = Math.exp(-0.5 * Math.pow(p[2] / 0.014, 2));
        const bustBand = Math.exp(-0.5 * Math.pow((y - 0.728) / 0.024, 2));
        const under = y < 0.728 && y > 0.695
          ? Math.exp(-0.5 * Math.pow((y - 0.705) / 0.014, 2))
            * Math.exp(-0.5 * Math.pow((Math.abs(p[2]) - 0.036) / 0.02, 2))
          : 0;
        t = Math.min(1, cleave * bustBand * 0.75 + under * 0.45);
      }
      const c = base.clone().lerp(shade, t);
      colors.push(c.r, c.g, c.b);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      const a = r * n + i;
      const b = r * n + (i + 1) % n;
      const c = (r + 1) * n + i;
      const d = (r + 1) * n + (i + 1) % n;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = name;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.visible = false;
  return mesh;
}

function buildWaistBridge(color) {
  const rings = WAIST_RINGS;
  const positions = [];
  const indices = [];
  const n = rings[0].length;
  for (let r = 0; r < rings.length; r++) {
    for (let i = 0; i < n; i++) {
      const p = rings[r][i];
      positions.push(p[0], p[1], p[2]);
    }
  }
  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < n; i++) {
      const a = r * n + i;
      const b = r * n + (i + 1) % n;
      const c = (r + 1) * n + i;
      const d = (r + 1) * n + (i + 1) % n;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  // Blend from bare-skin tone at the waist down to the stocking tone at the hips,
  // so the join does not read as a pale waistband.
  const colors = [];
  const top = new THREE.Color(0xeccfc4);
  const bot = new THREE.Color(0x8f6a5c);
  let yMin = Infinity, yMax = -Infinity;
  for (let r = 0; r < rings.length; r++) {
    const y = rings[r][0][1];
    if (y < yMin) yMin = y;
    if (y > yMax) yMax = y;
  }
  for (let r = 0; r < rings.length; r++) {
    const y = rings[r][0][1];
    const t = (y - yMin) / Math.max(1e-6, yMax - yMin);
    const c = bot.clone().lerp(top, t);
    for (let i = 0; i < n; i++) colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.62,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'hipFill';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.visible = false;
  return mesh;
}


let hipRimFlat = null; // { indices, originalY } back of the stocking rim
function prepareHipRim(mesh) {
  const g = mesh.geometry;
  const pos = g.attributes.position;
  const idx = g.index.array;
  const key = (i) => `${pos.getX(i).toFixed(5)},${pos.getY(i).toFixed(5)},${pos.getZ(i).toFixed(5)}`;
  const map = new Map();
  const idOf = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = key(i);
    if (!map.has(k)) map.set(k, map.size);
    idOf[i] = map.get(k);
  }
  const edges = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const ids = [idOf[idx[t]], idOf[idx[t + 1]], idOf[idx[t + 2]]];
    for (let e = 0; e < 3; e++) {
      const a = ids[e], b = ids[(e + 1) % 3];
      const k = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(k, (edges.get(k) || 0) + 1);
    }
  }
  const boundary = new Set();
  for (const [k, n] of edges) {
    if (n === 1) {
      const [a, b] = k.split(',').map(Number);
      boundary.add(a);
      boundary.add(b);
    }
  }
  const indices = [];
  const originalY = [];
  for (let i = 0; i < pos.count; i++) {
    if (!boundary.has(idOf[i])) continue;
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    // Back half only. Flattening the side rim opened gaps at the hips.
    if (y > 0.565 && y < 0.592 && Math.abs(z) < 0.12 && x < -0.005) {
      indices.push(i);
      originalY.push(y);
    }
  }
  hipRimFlat = { indices, originalY, applied: false };
  console.info('[SilkAndShade] back hip rim verts', indices.length);
}

function setHipRimFlat(flat) {
  if (!hipRimFlat || !bodyMesh) return;
  if (hipRimFlat.applied === !!flat) return;
  const pos = bodyMesh.geometry.attributes.position;
  for (let j = 0; j < hipRimFlat.indices.length; j++) {
    pos.setY(hipRimFlat.indices[j], flat ? 0.576 : hipRimFlat.originalY[j]);
  }
  pos.needsUpdate = true;
  hipRimFlat.applied = !!flat;
}

function applyClothingState() {
  if (!clothingParts || !bodyMesh) return;
  const g = bodyMesh.geometry;
  const { ranges, hipFill, skinMat, skinColor } = clothingParts;
  g.clearGroups();
  if (ranges.other.count) g.addGroup(ranges.other.start, ranges.other.count, MAT_ORIG);
  if (ranges.shirt.count) {
    g.addGroup(ranges.shirt.start, ranges.shirt.count, removeShirt ? MAT_SKIN : MAT_ORIG);
  }
  if (ranges.shirtHide && ranges.shirtHide.count) {
    g.addGroup(ranges.shirtHide.start, ranges.shirtHide.count, removeShirt ? MAT_HIDE : MAT_ORIG);
  }
  if (ranges.collar.count) {
    g.addGroup(ranges.collar.start, ranges.collar.count, removeShirt ? MAT_HIDE : MAT_ORIG);
  }
  if (ranges.detail.count) {
    g.addGroup(ranges.detail.start, ranges.detail.count, removeShirt ? MAT_HIDE : MAT_ORIG);
  }
  if (ranges.skirt.count) {
    g.addGroup(ranges.skirt.start, ranges.skirt.count, removeSkirt ? MAT_HIDE : MAT_ORIG);
  }

  if (clothingParts.torsoShell) {
    clothingParts.torsoShell.visible = !!removeShirt;
    if (clothingParts.torsoShell.material) {
      // Skin tone lives in vertex colours; keep material white so cleavage shading shows.
      clothingParts.torsoShell.material.color.set(0xffffff);
      clothingParts.torsoShell.material.vertexColors = true;
      clothingParts.torsoShell.material.roughness = 0.62;
    }
  }

  setHipRimFlat(!!removeSkirt);

  if (hipFill) {
    hipFill.visible = !!removeSkirt;
    if (hipFill.material) {
      hipFill.material.color.set(0xffffff);
      hipFill.material.vertexColors = true;
      hipFill.material.roughness = 0.62;
    }
  }

  if (skinMat && skinColor) {
    skinMat.color.copy(skinColor);
    skinMat.roughness = 0.62;
    skinMat.metalness = 0;
    skinMat.map = null;
    skinMat.normalMap = null;
    skinMat.needsUpdate = true;
  }
  bodyMesh.material = [clothingParts.origMat, clothingParts.skinMat, clothingParts.hideMat];
}

function prepareAlbedo(mesh) {
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  if (!mat || !mat.map || !mat.map.image) {
    console.warn('No albedo map to paint');
    return;
  }
  const img = mat.map.image;
  const w = img.width || img.videoWidth || 2048;
  const h = img.height || img.videoHeight || 2048;
  albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  albedoCtx = albedoCanvas.getContext('2d', { willReadFrequently: true });
  albedoCtx.drawImage(img, 0, 0, w, h);
  albedoBackup = albedoCtx.getImageData(0, 0, w, h);

  albedoTexture = new THREE.CanvasTexture(albedoCanvas);
  albedoTexture.colorSpace = THREE.SRGBColorSpace;
  albedoTexture.flipY = false; // glTF
  albedoTexture.generateMipmaps = false;
  albedoTexture.minFilter = THREE.LinearFilter;
  albedoTexture.magFilter = THREE.LinearFilter;
  albedoTexture.needsUpdate = true;
  // Preserve wrapping/filtering from original when possible
  if (mat.map.wrapS != null) albedoTexture.wrapS = mat.map.wrapS;
  if (mat.map.wrapT != null) albedoTexture.wrapT = mat.map.wrapT;
  mat.map = albedoTexture;
  mat.needsUpdate = true;
  buildLegUvMask();
  setupClothingParts(mesh);
  prepareHipRim(mesh);
}

function prepareMesh(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
        m.side = THREE.DoubleSide;
        if ('roughness' in m && m.roughness > 0.85) m.roughness = 0.72;
      }
    }
    if (!bodyMesh && o.geometry) bodyMesh = o;
  });
}

const loader = new GLTFLoader();
loader.load(
  './character.glb',
  (gltf) => {
    characterRoot = gltf.scene;
    prepareMesh(characterRoot);
    scene.add(characterRoot);
    poseArmsDown();
    frameObject(characterRoot);
    // Albedo image may need a tick to decode
    const tryAlbedo = () => {
      if (bodyMesh) prepareAlbedo(bodyMesh);
      if (!albedoTexture) {
        requestAnimationFrame(tryAlbedo);
        return;
      }
      loadingEl.hidden = true;
      setHint('開「撕破模式」，喺絲襪位置拖動');
    };
    tryAlbedo();
  },
  (ev) => {
    if (ev.total) loadBar.style.width = `${Math.round((100 * ev.loaded) / ev.total)}%`;
  },
  (err) => {
    console.error(err);
    loadingEl.innerHTML = '<div>載入失敗。請刷新再試。</div>';
  },
);

function tick() {
  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}
tick();

window.THREE = THREE;
window.__silk = {
  scene, camera, renderer, controls,
  get bodyMesh() { return bodyMesh; },
  get albedoCanvas() { return albedoCanvas; },
  stampTearAtUv, clearTears, undoTear, setTearMode, pickStocking,
  faceIsStocking, isStockingUv, buildLegUvMask, poseArmsDown, applyClothingState,
  get clothingParts() { return clothingParts; },
  get removeShirt() { return removeShirt; },
  set removeShirt(v) { removeShirt = !!v; if (toggleShirt) toggleShirt.checked = removeShirt; applyClothingState(); },
  get removeSkirt() { return removeSkirt; },
  set removeSkirt(v) { removeSkirt = !!v; if (toggleSkirt) toggleSkirt.checked = removeSkirt; applyClothingState(); },
  get legUvMask() { return legUvMask; },
  get decalCount() { return decalMeshes.length; },
  STOCKING_Y_MIN, STOCKING_Y_MAX, tearHistory,
};
