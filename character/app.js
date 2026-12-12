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
    setHint(removeShirt ? '已除去衫（平滑膚色身體）' : '已着返衫');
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

/** Reorder indices into material groups: other / shirt / skirt. */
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
  // Shirt torso bbox (exclude sleeves) from ORIGINAL indices before reorder
  let torsoBox = null;
  if (shirt >= 0) {
    const pos = g.attributes.position;
    let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9, zmin = 1e9, zmax = -1e9, n = 0;
    for (const t of comps[shirt].faces) {
      for (let k = 0; k < 3; k++) {
        const vi = orig[t * 3 + k];
        const x = pos.getX(vi), y = pos.getY(vi), z = pos.getZ(vi);
        if (Math.abs(z) > 0.11) continue;
        xmin = Math.min(xmin, x); xmax = Math.max(xmax, x);
        ymin = Math.min(ymin, y); ymax = Math.max(ymax, y);
        zmin = Math.min(zmin, z); zmax = Math.max(zmax, z);
        n++;
      }
    }
    if (n > 100) {
      torsoBox = { xmin, xmax, ymin, ymax, zmin, zmax };
      console.info('[SilkAndShade] torsoBox', n, ymin.toFixed(3), ymax.toFixed(3), 'z', zmin.toFixed(3), zmax.toFixed(3));
    }
  }
  const other = [], shirtIdx = [], skirtIdx = [];
  for (let t = 0; t < nFace; t++) {
    const a = orig[t * 3], b = orig[t * 3 + 1], c = orig[t * 3 + 2];
    if (t && false) {}
    if (shirt >= 0 && faceToRank[t] === shirt) shirtIdx.push(a, b, c);
    else if (skirt >= 0 && faceToRank[t] === skirt) skirtIdx.push(a, b, c);
    else other.push(a, b, c);
  }

  const merged = new Uint32Array(other.length + shirtIdx.length + skirtIdx.length);
  merged.set(other, 0);
  merged.set(shirtIdx, other.length);
  merged.set(skirtIdx, other.length + shirtIdx.length);
  g.setIndex(new THREE.BufferAttribute(merged, 1));
  g.clearGroups();
  // material slots: 0=original textured, 1=skin, 2=hidden
  // We'll assign groups dynamically in applyClothingState
  const ranges = {
    other: { start: 0, count: other.length },
    shirt: { start: other.length, count: shirtIdx.length },
    skirt: { start: other.length + shirtIdx.length, count: skirtIdx.length },
  };

  const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  let bodyRank = -1, legRank = 0;
  for (let i = 0; i < comps.length; i++) {
    if (i === shirt || i === skirt) continue;
    const c = comps[i];
    const zSpan = c.zmax - c.zmin;
    // Face/neck/upper chest: high Y, narrow Z
    if (c.ymin > 0.7 && zSpan < 0.15 && c.tris > 2000) { bodyRank = i; break; }
  }
  if (bodyRank < 0) {
    for (let i = 0; i < comps.length; i++) {
      if (i !== shirt && i !== skirt && comps[i].ymax > 0.9) { bodyRank = i; break; }
    }
  }
  let skinColor = sampleSkinColor(mesh, faceToRank, bodyRank, legRank);
  // Guarantee a readable peach under ACES (sampled face texels alone go chalk-white)
  {
    const peach = new THREE.Color(0xe8b49a);
    skinColor = skinColor.clone().lerp(peach, 0.55);
    console.info('[SilkAndShade] skin', '#' + skinColor.getHexString());
  }
  const skinMat = new THREE.MeshStandardMaterial({
    color: skinColor,
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  const hideMat = new THREE.MeshBasicMaterial({
    visible: false,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });

  // Sample stocking tone (legs) for hip fill — sheer stockings read as that tone
  let stockingColor = new THREE.Color(0xa87a6c);
  {
    const legs = sampleSkinColor(mesh, faceToRank, -1, 0);
    // Match sheer stocking look on the legs (darker than bare peach skin)
    stockingColor = legs.clone().lerp(new THREE.Color(0x9a6e62), 0.55);
    stockingColor.multiplyScalar(0.88);
  }
  console.info('[SilkAndShade] stocking', '#' + stockingColor.getHexString());

  const skirtComp = skirt >= 0 ? comps[skirt] : null;
  let hipFill = null;
  let bodyProxy = null;

  // --- Continuous hip / pelvis fill (stocking tone), overlaps stockings + waist ---
  {
    // Use leg/skirt widths for a hip that matches the character, not a floating cylinder
    const legC = comps[0]; // largest = legs
    const yBottom = 0.50; // overlaps stocking tops
    const yTop = 0.68;    // under shirt hem / into torso proxy
    const yMid = (yBottom + yTop) * 0.5;
    // Match upper-thigh width of legs (avoid skirt flare → no balloon belly)
    const sideFromLegs = legC ? (legC.zmax - legC.zmin) * 0.42 : 0.08;
    const halfSide = Math.max(0.058, Math.min(0.078, sideFromLegs));
    const depthSrc = torsoBox || { xmin: -0.04, xmax: 0.06 };
    const halfDepth = Math.max(0.044, Math.min(0.058, (depthSrc.xmax - depthSrc.xmin) * 0.42));
    // Nearly cylindrical — gentle hip, no pregnant bulge
    const profile = [
      new THREE.Vector2(halfSide * 0.88, -0.50),
      new THREE.Vector2(halfSide * 0.96, -0.25),
      new THREE.Vector2(halfSide * 1.00, 0.00),
      new THREE.Vector2(halfSide * 0.98, 0.25),
      new THREE.Vector2(halfSide * 0.90, 0.50),
    ];
    const hipGeo = new THREE.LatheGeometry(profile, 56);
    hipGeo.scale(1, (yTop - yBottom), halfDepth / halfSide);
    hipGeo.computeVertexNormals();
    const hipMat = new THREE.MeshStandardMaterial({
      color: stockingColor,
      roughness: 0.48,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    hipFill = new THREE.Mesh(hipGeo, hipMat);
    hipFill.position.set(0.02, yMid, 0);
    hipFill.castShadow = true;
    hipFill.receiveShadow = true;
    hipFill.visible = false;
    hipFill.name = 'hipFill';
    mesh.add(hipFill);
  }

  // --- Bare torso + continuous arms (no collar / buttons / cuffs) ---
  {
    const group = new THREE.Group();
    group.name = 'bodyProxy';
    group.visible = false;

    // Fixed proportions from skeleton (torsoBox Y can be noisy); Z/X from torsoBox if sane
    const yNeck = 0.805;
    const yWaist = 0.585; // meets hip fill + stocking tops
    const yMid = (yNeck + yWaist) * 0.5;
    let halfSide = 0.058;
    let halfDepth = 0.050;
    if (torsoBox && (torsoBox.ymax - torsoBox.ymin) < 0.45 && (torsoBox.ymax - torsoBox.ymin) > 0.08) {
      halfSide = Math.max(0.050, Math.min(0.072, (torsoBox.zmax - torsoBox.zmin) * 0.58));
      halfDepth = Math.max(0.044, Math.min(0.068, (torsoBox.xmax - torsoBox.xmin) * 0.50));
    }
    // Smooth torso silhouette — soft bust, no anatomical detail
    const torsoProfile = [
      new THREE.Vector2(halfSide * 0.82, -0.50),
      new THREE.Vector2(halfSide * 0.90, -0.28),
      new THREE.Vector2(halfSide * 0.98, -0.05),
      new THREE.Vector2(halfSide * 1.00, 0.12),
      new THREE.Vector2(halfSide * 0.92, 0.28),
      new THREE.Vector2(halfSide * 0.70, 0.42),
      new THREE.Vector2(halfSide * 0.40, 0.50),
    ];
    const torsoGeo = new THREE.LatheGeometry(torsoProfile, 56);
    torsoGeo.scale(1, (yNeck - yWaist), halfDepth / halfSide);
    torsoGeo.computeVertexNormals();
    const torsoMat = new THREE.MeshStandardMaterial({
      color: skinColor,
      roughness: 0.68,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    const torso = new THREE.Mesh(torsoGeo, torsoMat);
    torso.name = 'proxyTorso';
    torso.position.set(0.02, yMid, 0);
    torso.castShadow = true;
    torso.receiveShadow = true;
    group.add(torso);

    // One continuous limb mesh per arm (shoulder→wrist) to avoid doll elbow seams
    const makeLimb = (radiusTop, radiusBot, len) => {
      // Tapered cylinder along Y
      const geo = new THREE.CylinderGeometry(radiusBot, radiusTop, len, 14, 6);
      // Round the ends a bit with spheres
      const m = new THREE.Mesh(geo, torsoMat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };
    // Upper + forearm still separate but heavily overlapping + same radius near elbow
    const makeCap = (r, len) => {
      const geo = new THREE.CapsuleGeometry(r, Math.max(0.02, len - r * 2), 6, 14);
      const m = new THREE.Mesh(geo, torsoMat);
      m.castShadow = true;
      m.receiveShadow = true;
      return m;
    };
    // Thicker, longer capsules with intentional overlap at joints
    const L_upper = makeCap(0.020, 0.22);
    const L_fore = makeCap(0.017, 0.20);
    const R_upper = makeCap(0.020, 0.22);
    const R_fore = makeCap(0.017, 0.20);
    const L_shoulder = makeCap(0.024, 0.08);
    const R_shoulder = makeCap(0.024, 0.08);
    L_upper.name = 'proxyLUpper'; L_fore.name = 'proxyLFore';
    R_upper.name = 'proxyRUpper'; R_fore.name = 'proxyRFore';
    L_shoulder.name = 'proxyLShoulder'; R_shoulder.name = 'proxyRShoulder';
    group.add(L_upper, L_fore, R_upper, R_fore, L_shoulder, R_shoulder);

    mesh.add(group);
    bodyProxy = {
      group, torso, L_upper, L_fore, R_upper, R_fore, L_shoulder, R_shoulder,
      torsoMat, yWaist, yNeck,
    };
  }

  mesh.material = [origMat, skinMat, hideMat];
  clothingParts = {
    ranges,
    shirtRank: shirt,
    skirtRank: skirt,
    skinMat,
    hideMat,
    origMat,
    hipFill,
    bodyProxy,
    skinColor,
    stockingColor,
    comps,
    torsoBox,
  };
  applyClothingState();
  return clothingParts;
}

function placeCapsule(mesh, a, b, nominalLen, overlap = 0.12) {
  // Extend slightly past endpoints so neighboring capsules blend
  const dir = b.clone().sub(a);
  const len0 = dir.length();
  if (len0 < 1e-5) { mesh.visible = false; return; }
  dir.normalize();
  const a2 = a.clone().addScaledVector(dir, -len0 * overlap * 0.5);
  const b2 = b.clone().addScaledVector(dir, len0 * overlap * 0.5);
  const mid = a2.clone().add(b2).multiplyScalar(0.5);
  const len = a2.distanceTo(b2);
  mesh.position.copy(mid);
  mesh.visible = true;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  mesh.quaternion.copy(q);
  const sy = Math.max(0.4, len / Math.max(0.01, nominalLen));
  mesh.scale.set(1.05, sy, 1.05);
}

function updateBodyProxy() {
  const proxy = clothingParts?.bodyProxy;
  if (!proxy || !bodyMesh?.skeleton) return;
  bodyMesh.updateMatrixWorld(true);
  const bones = bodyMesh.skeleton.bones;
  const byName = Object.fromEntries(bones.map((b) => [b.name, b]));
  const localOf = (bone) => {
    if (!bone) return null;
    const w = new THREE.Vector3().setFromMatrixPosition(bone.matrixWorld);
    return bodyMesh.worldToLocal(w);
  };

  const hip = localOf(byName.Hip || byName.Pelvis || byName.Waist);
  const spine2 = localOf(byName.Spine02 || byName.Spine01);
  const neck = localOf(byName.NeckTwist01 || byName.NeckTwist02 || byName.Head);
  if (hip && neck) {
    const top = neck;
    const bot = hip.clone();
    // Keep torso spanning waist→neck; nudge center toward chest
    const mid = bot.clone().lerp(top, 0.55);
    if (spine2) mid.lerp(spine2, 0.25);
    proxy.torso.position.set(mid.x + 0.008, mid.y, mid.z);
    const span = Math.max(0.12, top.y - bot.y);
    const baseSpan = Math.max(0.12, proxy.yNeck - proxy.yWaist);
    proxy.torso.scale.set(1, span / baseSpan, 1);
  }

  const placeArm = (clav, upper, fore, hand, shoulderMesh, upperMesh, foreMesh) => {
    const c = localOf(clav);
    const u = localOf(upper);
    const f = localOf(fore);
    const h = localOf(hand);
    if (c && u) placeCapsule(shoulderMesh, c, u, 0.06);
    else shoulderMesh.visible = false;
    if (u && f) placeCapsule(upperMesh, u, f, 0.18);
    else upperMesh.visible = false;
    if (f && h) placeCapsule(foreMesh, f, h, 0.15);
    else foreMesh.visible = false;
  };

  placeArm(
    byName.L_Clavicle, byName.L_Upperarm, byName.L_Forearm, byName.L_Hand,
    proxy.L_shoulder, proxy.L_upper, proxy.L_fore,
  );
  placeArm(
    byName.R_Clavicle, byName.R_Upperarm, byName.R_Forearm, byName.R_Hand,
    proxy.R_shoulder, proxy.R_upper, proxy.R_fore,
  );
}

function applyClothingState() {
  if (!clothingParts || !bodyMesh) return;
  const g = bodyMesh.geometry;
  const { ranges, hipFill, bodyProxy, skinMat, skinColor, stockingColor } = clothingParts;
  g.clearGroups();
  if (ranges.other.count) g.addGroup(ranges.other.start, ranges.other.count, MAT_ORIG);
  // Hide shirt entirely — proxy provides bare torso/arms (no collar/buttons)
  if (ranges.shirt.count) {
    g.addGroup(ranges.shirt.start, ranges.shirt.count, removeShirt ? MAT_HIDE : MAT_ORIG);
  }
  if (ranges.skirt.count) {
    g.addGroup(ranges.skirt.start, ranges.skirt.count, removeSkirt ? MAT_HIDE : MAT_ORIG);
  }

  if (bodyProxy) {
    bodyProxy.group.visible = !!removeShirt;
    if (removeShirt) {
      if (bodyProxy.torsoMat && skinColor) bodyProxy.torsoMat.color.copy(skinColor);
      updateBodyProxy();
    }
  }

  if (hipFill) {
    // Only when skirt is off — overlaps torso bottom and stocking tops
    hipFill.visible = !!removeSkirt;
    if (hipFill.material && stockingColor) {
      hipFill.material.color.copy(stockingColor);
      hipFill.material.roughness = 0.55;
    }
  }

  if (skinMat && skinColor) {
    skinMat.color.copy(skinColor);
    skinMat.roughness = 0.72;
    skinMat.metalness = 0;
    skinMat.map = null;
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
