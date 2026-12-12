/**
 * Silk and Shade — character viewer (first web version)
 * Tear silhouette from web/fabric.js (TearProfile), stamped into the albedo at hit UVs.
 * Based on csdjk/LcL-SilkAndShade (MIT, © 2026 Li ChangLong).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const canvas = document.getElementById('viewport');
const loadingEl = document.getElementById('loading');
const loadBar = document.getElementById('loadBar');
const hintEl = document.getElementById('hint');
const strengthInput = document.getElementById('strength');
const strengthOut = document.getElementById('strengthOut');
const scaleInput = document.getElementById('scale');
const scaleOut = document.getElementById('scaleOut');
const modeBtn = document.getElementById('mode');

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
const tearHistory = []; // ImageData snapshots for undo
let seedCounter = 100;
// Skin joint indices for legs (from GLB skin joints order)
const LEG_JOINTS = new Set([3,4,5,6,7,8,9,10, 11,12,13,14,15,16,17,18]); // L/R thigh,calf,foot,twists

let tearMode = false;
let dragging = false;
let dragStart = null;

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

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

function faceIsLeg(face) {
  if (!bodyMesh || !face || !bodyMesh.geometry) return false;
  // GLTFLoader uses skinIndex / skinWeight
  const ji = bodyMesh.geometry.attributes.skinIndex;
  const wi = bodyMesh.geometry.attributes.skinWeight;
  if (!ji || !wi) return true; // fallback: allow
  const idx = [face.a, face.b, face.c];
  let leg = 0;
  for (const v of idx) {
    let wLeg = 0;
    for (let k = 0; k < 4; k++) {
      const j = ji.getX ? (k===0?ji.getX(v):k===1?ji.getY(v):k===2?ji.getZ(v):ji.getW(v)) : ji.array[v*4+k];
      const w = wi.getX ? (k===0?wi.getX(v):k===1?wi.getY(v):k===2?wi.getZ(v):wi.getW(v)) : wi.array[v*4+k];
      if (LEG_JOINTS.has(j | 0)) wLeg += w;
    }
    if (wLeg > 0.35) leg++;
  }
  return leg >= 2;
}

function pickStocking(ev) {
  if (!bodyMesh) return null;
  ndcFromEvent(ev);
  raycaster.setFromCamera(pointer, camera);
  const hits = raycaster.intersectObject(bodyMesh, true);
  if (!hits.length) return null;
  const hit = hits[0];
  if (hit.point.y < STOCKING_Y_MIN || hit.point.y > STOCKING_Y_MAX) return null;
  if (!hit.uv) return null;
  if (hit.face && !faceIsLeg(hit.face)) return null;
  const rgb = sampleAlbedo(hit.uv);
  if (!isStockingTexel(rgb)) return null;
  return {
    point: hit.point.clone(),
    uv: hit.uv.clone(),
    face: hit.face,
    y: hit.point.y,
    rgb,
  };
}

/** Build a tear stamp canvas (transparent outside the silhouette). */
function makeTearStamp(strength, angleDeg, scale, seed) {
  const SF = window.SilkFabric;
  const swatch = SF.renderSwatch({ seed: seed | 0, strength, angle: angleDeg, net: false });
  const size = SF.SIZE;
  const src = swatch.pixels; // row 0 = bottom
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let row = 0; row < size; row++) {
    const srcRow = size - 1 - row;
    for (let col = 0; col < size; col++) {
      const si = (srcRow * size + col) * 4;
      const di = (row * size + col) * 4;
      const r = src[si], g = src[si + 1], b = src[si + 2];
      const isHole = r < 50 && g < 45 && b < 60;
      const isRim = r > 200 && g > 150 && b > 100;
      if (isHole) {
        img.data[di] = 28; img.data[di + 1] = 12; img.data[di + 2] = 14; img.data[di + 3] = 255;
      } else if (isRim) {
        img.data[di] = 255; img.data[di + 1] = 236; img.data[di + 2] = 214; img.data[di + 3] = 255;
      } else {
        img.data[di + 3] = 0;
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return { canvas: c, dimensions: swatch.dimensions };
}

function sampleAlbedo(uv) {
  if (!albedoCtx || !albedoCanvas) return null;
  const x = Math.max(0, Math.min(albedoCanvas.width - 1, Math.floor(uv.x * albedoCanvas.width)));
  const y = Math.max(0, Math.min(albedoCanvas.height - 1, Math.floor((1 - uv.y) * albedoCanvas.height)));
  const d = albedoCtx.getImageData(x, y, 1, 1).data;
  return { r: d[0], g: d[1], b: d[2] };
}

/** Nude sheer stockings / skin: reject white shirt & red plaid. */
function isStockingTexel(rgb) {
  if (!rgb) return false;
  const { r, g, b } = rgb;
  // red plaid
  if (r > 120 && r > g * 1.25 && r > b * 1.25) return false;
  // near-white shirt
  if (r > 200 && g > 200 && b > 200) return false;
  // dark hair / shoes
  if (r < 45 && g < 45 && b < 45) return false;
  // beige / nude / soft pink skin-stocking
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const warm = r >= g - 5 && r >= b - 10;
  return warm && max > 70 && min > 40 && (max - min) < 90;
}

function stampTearAtUv(uv, strength, angleDeg, scale) {
  if (!albedoCtx || !albedoCanvas) return false;
  const seed = (seedCounter++ * 97 + 13) | 0;
  const { canvas: stamp, dimensions } = makeTearStamp(strength, angleDeg, scale, seed);

  // Save for undo
  tearHistory.push(albedoCtx.getImageData(0, 0, albedoCanvas.width, albedoCanvas.height));
  if (tearHistory.length > 20) tearHistory.shift();

  const w = albedoCanvas.width;
  const h = albedoCanvas.height;
  // glTF UV: V=0 at bottom → canvas Y = (1-v)*h
  const cx = uv.x * w;
  const cy = (1 - uv.y) * h;

  // Stamp size in texels: TearProfile is ~20–40 mm; atlas covers whole body ~1.8 m tall → rough scale
  const basePx = Math.max(90, Math.min(w, h) * 0.07 * scale);
  const aspect = (dimensions.maxWidthMm || 20) / Math.max(1, dimensions.heightMm || 30);
  const stampW = basePx * Math.max(0.7, Math.min(1.6, aspect * 1.2));
  const stampH = basePx;

  albedoCtx.save();
  albedoCtx.translate(cx, cy);
  albedoCtx.rotate((-angleDeg * Math.PI) / 180);
  albedoCtx.beginPath();
  albedoCtx.ellipse(0, 0, stampW * 0.52, stampH * 0.52, 0, 0, Math.PI * 2);
  albedoCtx.clip();
  albedoCtx.globalCompositeOperation = 'source-over';
  albedoCtx.drawImage(stamp, -stampW / 2, -stampH / 2, stampW, stampH);
  albedoCtx.restore();

  albedoTexture.needsUpdate = true;
  if (bodyMesh) {
    const mat = Array.isArray(bodyMesh.material) ? bodyMesh.material[0] : bodyMesh.material;
    if (mat) mat.needsUpdate = true;
  }
  try { renderer.initTexture(albedoTexture); } catch (_) {}
  return true;
}

function clearTears() {
  if (!albedoCtx || !albedoBackup) return;
  albedoCtx.putImageData(albedoBackup, 0, 0);
  albedoTexture.needsUpdate = true;
  tearHistory.length = 0;
}

function undoTear() {
  if (!albedoCtx || !tearHistory.length) return;
  const prev = tearHistory.pop();
  albedoCtx.putImageData(prev, 0, 0);
  albedoTexture.needsUpdate = true;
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
  const ok = stampTearAtUv(dragStart.hit.uv, strength, angle, scale);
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
  albedoTexture.needsUpdate = true;
  // Preserve wrapping/filtering from original when possible
  if (mat.map.wrapS != null) albedoTexture.wrapS = mat.map.wrapS;
  if (mat.map.wrapT != null) albedoTexture.wrapT = mat.map.wrapT;
  mat.map = albedoTexture;
  mat.needsUpdate = true;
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
  STOCKING_Y_MIN, STOCKING_Y_MAX, tearHistory,
};
