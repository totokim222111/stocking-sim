import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { StockingAudioEngine } from './audio/stocking-audio';
import { CharacterReactionController } from './engine/character-reactions';
import {
  inspectCharacterRig,
  rescaleCharacterRig,
  setCharacterWearables,
} from './engine/character-rig';
import { CHARACTER_PRESETS } from './engine/characters';
import { LadderRunSimulator } from './engine/ladder-run';
import { SecondaryPhysicsController } from './engine/secondary-physics';
import { type LegTissueInput, ThighSoftTissueSolver } from './engine/soft-tissue';
import { buildFittedStockings, type FittedStockingSet } from './engine/stocking-fit';
import { StockingLegSolver } from './engine/stocking-solver';
import type {
  CameraPresetId,
  CharacterId,
  CharacterRig,
  InteractionMode,
  LegSide,
  LightingPresetId,
  StockingConfig,
  VrQualityTier,
} from './engine/types';
import { WaterSpraySystem } from './engine/water-spray';
import {
  createSharedStockingUniforms,
  createStockingCapMaterial,
  createStockingSleeveMaterials,
  patternToInt,
  styleModeToInt,
} from './shaders/stocking-material';
import { StockingHud } from './ui/hud';
import { StockingPointerController } from './ui/interaction';
import { VrSessionManager } from './vr/vr-manager';

interface SimRuntime {
  rig: CharacterRig;
  reactions: CharacterReactionController;
  secondary: SecondaryPhysicsController;
  softTissue: ThighSoftTissueSolver;
  fitted: FittedStockingSet;
  ladderL: LadderRunSimulator;
  ladderR: LadderRunSimulator;
  solverL: StockingLegSolver;
  solverR: StockingLegSolver;
  capMat: THREE.MeshPhysicalMaterial;
  sleeveMaterials: THREE.MeshPhysicalMaterial[];
}

interface CharacterAssetBundle {
  pbrBuf: ArrayBuffer;
  motionClips: THREE.AnimationClip[];
  manifest?: Record<string, any>;
}

async function fetchArrayBufferWithProgress(
  url: string,
  fallbackBytes: number,
  onProgress: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  const headerLen = Number(res.headers.get('content-length') || 0);
  const total = headerLen > 0 ? headerLen : fallbackBytes;
  if (!res.body) {
    const buf = await res.arrayBuffer();
    onProgress(1);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onProgress(Math.min(0.99, loaded / Math.max(1, total)));
    }
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  onProgress(1);
  return out.buffer;
}

/**
 * 어두운 슬레이트 스튜디오 내부에 좌/우 세로 스트립 소프트박스와 후면 림 스트립을 배치한 PMREM 환경맵.
 * 다리 정면·측면을 따라 길고 매끄러운 나일론 실크 하이라이트 띠를 만든다.
 */
function createDarkStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#0c1418');

  const leftStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 6.2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.9, 2.85, 2.75), side: THREE.DoubleSide }),
  );
  leftStrip.position.set(-2.35, 1.4, 2.1);
  leftStrip.lookAt(0, 0.7, 0);
  envScene.add(leftStrip);

  const rightStrip = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 6.2),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.7, 2.68, 2.6), side: THREE.DoubleSide }),
  );
  rightStrip.position.set(2.35, 1.4, 2.1);
  rightStrip.lookAt(0, 0.7, 0);
  envScene.add(rightStrip);

  const topRim = new THREE.Mesh(
    new THREE.PlaneGeometry(5.5, 1.6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.9, 2.05, 2.2), side: THREE.DoubleSide }),
  );
  topRim.position.set(0, 3.6, -1.8);
  topRim.lookAt(0, 0.7, 0);
  envScene.add(topRim);

  const envTex = pmrem.fromScene(envScene, 0.035).texture;
  pmrem.dispose();
  return envTex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  grad.addColorStop(0, 'rgba(6, 10, 12, 0.56)');
  grad.addColorStop(0.55, 'rgba(6, 10, 12, 0.22)');
  grad.addColorStop(1, 'rgba(6, 10, 12, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

function computeVisibleFloorY(rig: CharacterRig, showShoes: boolean): number {
  rig.root.updateMatrixWorld(true);
  const targets = showShoes
    ? [...rig.shoeMeshes.left, ...rig.shoeMeshes.right]
    : [...rig.bareFootMeshes.left, ...rig.bareFootMeshes.right];
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const obj of targets) {
    obj.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh) return;
      const m = child as THREE.Mesh;
      if ((m as THREE.SkinnedMesh).isSkinnedMesh) {
        const sm = m as THREE.SkinnedMesh;
        sm.computeBoundingBox();
        if (sm.boundingBox) {
          tmp.copy(sm.boundingBox).applyMatrix4(sm.matrixWorld);
          box.union(tmp);
        }
      } else {
        if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
        if (m.geometry.boundingBox) {
          tmp.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
          box.union(tmp);
        }
      }
    });
  }
  return Number.isFinite(box.min.y) ? box.min.y : rig.metrics.minY;
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('scene-canvas') as HTMLCanvasElement;
  const reticle = document.getElementById('pinch-reticle');
  const hudRoot = document.getElementById('hud-root')!;
  const loadingScreen = document.getElementById('loading-screen');
  const loadingAvatar = document.getElementById('loading-avatar') as HTMLImageElement | null;
  const loadingBarFill = document.getElementById('loading-bar-fill');
  const loadingPctEl = document.getElementById('loading-pct');
  const loadingLabelEl = document.getElementById('loading-label');

  let shownLoadingPct = 0;
  let hideTimer: number | null = null;

  const setLoadingTheme = (charId: CharacterId) => {
    const preset = CHARACTER_PRESETS[charId];
    if (loadingScreen) loadingScreen.dataset.character = charId;
    if (loadingAvatar) {
      loadingAvatar.src = preset.avatarUrl;
      loadingAvatar.alt = `${preset.name} 치비 아이콘`;
    }
  };

  const setLoadingProgress = (pct: number, label?: string, force = false) => {
    const clamped = Math.max(0, Math.min(100, pct));
    shownLoadingPct = force ? clamped : Math.max(shownLoadingPct, clamped);
    if (loadingBarFill) loadingBarFill.style.width = `${Math.max(4, shownLoadingPct).toFixed(1)}%`;
    if (loadingPctEl) loadingPctEl.textContent = `${Math.round(shownLoadingPct)}%`;
    if (label && loadingLabelEl) loadingLabelEl.textContent = label;
  };

  const hideLoadingScreen = () => {
    setLoadingProgress(100, '준비 완료!');
    if (loadingScreen) {
      if (hideTimer !== null) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => {
        loadingScreen.classList.add('is-done');
        loadingScreen.setAttribute('aria-hidden', 'true');
        hideTimer = null;
      }, 220);
    }
  };

  const showLoadingScreen = (pct: number, label: string, charId?: CharacterId) => {
    if (hideTimer !== null) {
      window.clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (charId) setLoadingTheme(charId);
    if (loadingScreen) {
      loadingScreen.classList.remove('is-done');
      loadingScreen.removeAttribute('aria-hidden');
    }
    setLoadingProgress(pct, label, true);
  };

  setLoadingTheme('gemhwang');
  setLoadingProgress(4, '스튜디오 조명 준비 중...');

  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || window.innerWidth <= 720;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = null;
  scene.environment = createDarkStudioEnvironment(renderer);

  const camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.05, 30);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 0.35;
  controls.maxDistance = 4.2;
  controls.maxPolarAngle = Math.PI * 0.62;

  const hemiLight = new THREE.HemisphereLight('#b9ced4', '#162126', 0.62);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight('#fff5ec', 2.25);
  keyLight.position.set(1.25, 2.45, 1.85);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.setScalar(isMobile ? 1024 : 2048);
  keyLight.shadow.camera.near = 0.4;
  keyLight.shadow.camera.far = 6.5;
  keyLight.shadow.camera.left = -0.9;
  keyLight.shadow.camera.right = 0.9;
  keyLight.shadow.camera.top = 2.0;
  keyLight.shadow.camera.bottom = -0.2;
  keyLight.shadow.bias = -0.00025;
  keyLight.shadow.normalBias = 0.004;
  keyLight.shadow.radius = 2.5;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight('#9cb8c9', 0.95);
  fillLight.position.set(-1.65, 1.35, 1.45);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight('#e4f2f8', 1.45);
  rimLight.position.set(-0.6, 1.85, -2.0);
  scene.add(rimLight);

  const floorMat = new THREE.MeshStandardMaterial({
    color: '#1b282d',
    roughness: 0.88,
    metalness: 0.04,
    transparent: true,
    opacity: 0.55,
  });
  const floorMesh = new THREE.Mesh(new THREE.CircleGeometry(4.5, 48), floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  scene.add(floorMesh);

  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95, 0.95),
    new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
    }),
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.002;
  scene.add(contactShadow);

  // 분무기 물안개·젖음·튕김 물튐 통합 시뮬레이터 (총 2 draw calls)
  const waterSpray = new WaterSpraySystem();
  scene.add(waterSpray.group);

  let activeCharacter: CharacterId = 'gemhwang';
  let activeManifest: Record<string, any> | undefined;
  let activeMotionClips: THREE.AnimationClip[] = [];
  let isSwitchingCharacter = false;
  let vrOptimizedActive = false;
  let vrQualityTier: VrQualityTier = 'performance';
  const assetCache = new Map<CharacterId, CharacterAssetBundle>();

  const initialPreset = CHARACTER_PRESETS[activeCharacter];
  const config: StockingConfig = {
    denier: initialPreset.defaultDenier,
    elasticity: 1.0,
    colorHex: initialPreset.defaultColorHex,
    sheenHex: initialPreset.defaultSheenHex,
    pattern: 'plain',
    styleMode: initialPreset.defaultStyleMode,
    pose: 'stand',
    lighting: 'dark_studio',
    showLoafers: true,
    showSkirt: true,
    showJacket: true,
    showPouch: true,
  };
  let interactionMode: InteractionMode = 'pull';
  let activeCamPreset: CameraPresetId = 'legs';

  const sharedUniforms = createSharedStockingUniforms();

  const applyLightingPreset = (preset: LightingPresetId) => {
    const rootStyle = document.documentElement.style;
    if (preset === 'rim_dramatic') {
      rootStyle.setProperty('--bg-top', '#24343b');
      rootStyle.setProperty('--bg-mid', '#131d22');
      rootStyle.setProperty('--bg-bottom', '#0a1013');
      hemiLight.intensity = 0.36;
      keyLight.intensity = 1.8;
      fillLight.intensity = 0.65;
      rimLight.intensity = 2.6;
      floorMat.color.set('#131d21');
      floorMat.opacity = 0.65;
      renderer.toneMappingExposure = 1.02;
    } else if (preset === 'bright_studio') {
      rootStyle.setProperty('--bg-top', '#d7d2cc');
      rootStyle.setProperty('--bg-mid', '#beb7af');
      rootStyle.setProperty('--bg-bottom', '#a9a198');
      hemiLight.intensity = 0.95;
      keyLight.intensity = 2.15;
      fillLight.intensity = 1.05;
      rimLight.intensity = 1.15;
      floorMat.color.set('#cfc7be');
      floorMat.opacity = 0.48;
      renderer.toneMappingExposure = 1.0;
    } else {
      rootStyle.setProperty('--bg-top', '#374c54');
      rootStyle.setProperty('--bg-mid', '#1e2c32');
      rootStyle.setProperty('--bg-bottom', '#121b1f');
      hemiLight.intensity = 0.62;
      keyLight.intensity = 2.25;
      fillLight.intensity = 0.95;
      rimLight.intensity = 1.45;
      floorMat.color.set('#1b282d');
      floorMat.opacity = 0.55;
      renderer.toneMappingExposure = 1.05;
    }
  };

  let runtime: SimRuntime | null = null;
  let totalImpactCount = 0;

  /**
   * VR 전용 그래픽·드로우콜 최적화 프로필 적용/해제.
   * - VR 입장 시 실시간 그림자 패스(~25 draw calls, ~120k tris) 제거(바닥 접지 그림자로 대체),
   *   스타킹 BackSide 2차 패스 생략(2 draw calls + 12k tris + 50% 반투명 필레이트 절감),
   *   파티클·XPBD 서브스텝 경량화.
   */
  const applyVrGraphicsProfile = (optimized: boolean, tier: VrQualityTier) => {
    vrOptimizedActive = optimized;
    vrQualityTier = tier;

    const disableRealShadows = optimized;
    renderer.shadowMap.enabled = !disableRealShadows;
    keyLight.castShadow = !disableRealShadows;

    // VR 배경은 투명 CSS 그라데이션이 보이지 않으므로 스튜디오 다크 슬레이트 배경색 부여
    scene.background = vr.isInVr ? new THREE.Color('#141f25') : null;
    waterSpray.setQualityBudget(optimized && tier === 'performance');

    if (runtime) {
      const hideBackPass = optimized;
      runtime.solverL.meshBack.visible = !hideBackPass;
      runtime.solverR.meshBack.visible = !hideBackPass;
      for (const m of runtime.rig.allMeshes) {
        m.castShadow = !disableRealShadows;
      }
    }

    document.body.classList.toggle('is-vr-session', vr.isInVr);
    controls.enabled = !vr.isInVr;
  };

  const updateFloorLevel = () => {
    if (!runtime) return;
    const floorY = computeVisibleFloorY(runtime.rig, config.showLoafers);
    floorMesh.position.y = floorY;
    contactShadow.position.set(runtime.rig.metrics.centerX, floorY + 0.002, runtime.rig.metrics.centerZ);
  };

  const syncUniformsFromConfig = () => {
    sharedUniforms.uNylonColor.value.set(config.colorHex);
    sharedUniforms.uSheenColor.value.set(config.sheenHex);
    sharedUniforms.uDenier.value = config.denier;
    sharedUniforms.uPattern.value = patternToInt(config.pattern);
    sharedUniforms.uStyleMode.value = styleModeToInt(config.styleMode);
    const isKneehigh = config.styleMode === 'kneehigh';
    if (runtime) {
      runtime.capMat.sheenColor.set(config.sheenHex);
      runtime.capMat.sheen = isKneehigh ? 0.22 : 0.85;
      runtime.capMat.sheenRoughness = isKneehigh ? 0.82 : 0.34;
      runtime.capMat.anisotropy = isKneehigh ? 0.14 : 0.75;
      runtime.capMat.envMapIntensity = isKneehigh ? 0.55 : 1.3;
      for (const m of runtime.sleeveMaterials) {
        m.sheenColor.set(config.sheenHex);
        m.sheen = isKneehigh ? 0.22 : 0.85;
        m.sheenRoughness = isKneehigh ? 0.82 : 0.34;
        m.anisotropy = isKneehigh ? 0.14 : 0.82;
        m.envMapIntensity = isKneehigh ? 0.55 : 1.35;
      }
      runtime.rig.skinUniforms.uStyleMode.value = styleModeToInt(config.styleMode);
      runtime.rig.skinUniforms.uElasticity.value = config.elasticity;
      runtime.rig.skinUniforms.uDenier.value = config.denier;
    }
  };
  syncUniformsFromConfig();
  applyLightingPreset(config.lighting);

  const audio = new StockingAudioEngine();
  let camAnim: {
    active: boolean;
    fromPos: THREE.Vector3;
    toPos: THREE.Vector3;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    t: number;
  } | null = null;

  const computeCameraTarget = (preset: CameraPresetId): { pos: THREE.Vector3; target: THREE.Vector3 } => {
    const m = runtime?.rig.metrics;
    const scale = m?.scale ?? 1;
    const h = m?.heightM ?? 1.56;
    const cx = m?.centerX ?? 0;
    const cz = m?.centerZ ?? 0;
    const aspect = camera.aspect;
    const narrowBoost = aspect < 0.75 ? 1.25 : 1.0;

    switch (preset) {
      case 'thighs':
        return {
          target: new THREE.Vector3(cx, m ? m.topBandY - 0.14 * scale : h * 0.42, cz),
          pos: new THREE.Vector3(
            cx + 0.14 * scale,
            m ? m.topBandY - 0.11 * scale : h * 0.44,
            cz + 0.86 * scale * narrowBoost,
          ),
        };
      case 'calves':
        return {
          target: new THREE.Vector3(cx, m ? m.kneeY - 0.16 * scale : h * 0.21, cz),
          pos: new THREE.Vector3(
            cx - 0.14 * scale,
            m ? m.kneeY - 0.12 * scale : h * 0.24,
            cz + 0.86 * scale * narrowBoost,
          ),
        };
      case 'full':
        return {
          target: new THREE.Vector3(cx, m ? m.minY + h * 0.48 : h * 0.48, cz),
          pos: new THREE.Vector3(
            cx + 0.22 * scale,
            m ? m.minY + h * 0.56 : h * 0.56,
            cz + 2.68 * scale * narrowBoost,
          ),
        };
      case 'face':
        return {
          target: new THREE.Vector3(cx, m ? m.minY + h * 0.85 : h * 0.85, cz),
          pos: new THREE.Vector3(
            cx + 0.1 * scale,
            m ? m.minY + h * 0.87 : h * 0.87,
            cz + 0.72 * scale * narrowBoost,
          ),
        };
      case 'legs':
      default:
        return {
          target: new THREE.Vector3(cx, m ? m.minY + h * 0.30 : h * 0.30, cz),
          pos: new THREE.Vector3(
            cx + 0.38 * scale,
            m ? m.minY + h * 0.36 : h * 0.36,
            cz + 1.38 * scale * narrowBoost,
          ),
        };
    }
  };

  const snapCamera = (preset: CameraPresetId, instant = false) => {
    activeCamPreset = preset;
    if (vr.isInVr) return;
    const { pos, target } = computeCameraTarget(preset);
    if (instant) {
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      camAnim = null;
    } else {
      camAnim = {
        active: true,
        fromPos: camera.position.clone(),
        toPos: pos,
        fromTarget: controls.target.clone(),
        toTarget: target,
        t: 0,
      };
    }
  };

  const disposeRuntime = () => {
    if (!runtime) return;
    runtime.secondary.dispose();
    runtime.softTissue.dispose();
    for (const c of runtime.fitted.briefCaps) c.removeFromParent();
    for (const c of runtime.fitted.footCaps) c.removeFromParent();
    scene.remove(runtime.rig.root);
    scene.remove(runtime.solverL.meshBack, runtime.solverL.meshFront);
    scene.remove(runtime.solverR.meshBack, runtime.solverR.meshFront);
    runtime.solverL.dispose();
    runtime.solverR.dispose();
    runtime.ladderL.dispose();
    runtime.ladderR.dispose();
    runtime.capMat.dispose();
    runtime.sleeveMaterials.forEach((m) => m.dispose());
    runtime = null;
  };

  const makeTissueInputs = (
    solverL: StockingLegSolver,
    solverR: StockingLegSolver,
  ): [LegTissueInput, LegTissueInput] => [
    {
      styleMode: config.styleMode,
      cuffV: solverL.currentCuffV,
      slouch: solverL.slouchRatio,
      elasticity: config.elasticity,
      denier: config.denier,
      pullLegV: solverL.getActivePullLegV(),
      pullStrength: solverL.currentStrainRatio,
    },
    {
      styleMode: config.styleMode,
      cuffV: solverR.currentCuffV,
      slouch: solverR.slouchRatio,
      elasticity: config.elasticity,
      denier: config.denier,
      pullLegV: solverR.getActivePullLegV(),
      pullStrength: solverR.currentStrainRatio,
    },
  ];

  // 분무기 광선 -> 스타킹/허벅지 피부 정밀 매핑 및 미스트 분사
  const sprayRaycaster = new THREE.Raycaster();
  const sprayNozzleOrigin = new THREE.Vector3();
  const sprayCamRight = new THREE.Vector3();
  const sprayCamUp = new THREE.Vector3();
  const sprayCamDir = new THREE.Vector3();
  const tmpImpactPos = new THREE.Vector3();
  const tmpImpactNorm = new THREE.Vector3();

  const sprayAlongRay = (origin: THREE.Vector3, dir: THREE.Vector3, fromDesktopCamera: boolean): boolean => {
    if (!runtime) return false;
    sprayRaycaster.ray.origin.copy(origin);
    sprayRaycaster.ray.direction.copy(dir).normalize();

    const targets: THREE.Object3D[] = [
      runtime.solverL.meshFront,
      runtime.solverR.meshFront,
      ...runtime.rig.legSkinMeshes.filter((m) => m.visible),
    ];
    const hits = sprayRaycaster.intersectObjects(targets, false);
    if (hits.length === 0) return false;

    const hit = hits[0];
    const m = runtime.rig.metrics;
    const spanY = Math.max(0.15, m.topBandY - m.ankleBandY);
    const legV = (hit.point.y - m.ankleBandY) / spanY;
    if (legV < -0.02 || legV > 1.16) return false;

    let side: LegSide;
    let legU: number;
    if (hit.object === runtime.solverL.meshFront) {
      side = 'L';
      legU = hit.uv ? hit.uv.x : 0.5;
    } else if (hit.object === runtime.solverR.meshFront) {
      side = 'R';
      legU = hit.uv ? hit.uv.x : 0.5;
    } else {
      side = hit.point.x >= m.centerX ? 'L' : 'R';
      const sleeve = side === 'L' ? runtime.fitted.left : runtime.fitted.right;
      const row = Math.max(0, Math.min(sleeve.rows - 1, Math.round(Math.max(0, Math.min(1, legV)) * (sleeve.rows - 1))));
      const cx = sleeve.rowCenters[row * 2];
      const cz = sleeve.rowCenters[row * 2 + 1];
      const ang = Math.atan2(hit.point.z - cz, hit.point.x - cx);
      legU = (((ang + Math.PI * 0.5) / (Math.PI * 2)) % 1 + 1) % 1;
    }

    if (fromDesktopCamera) {
      camera.getWorldDirection(sprayCamDir);
      sprayCamRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      sprayCamUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();
      const s = m.scale;
      sprayNozzleOrigin
        .copy(camera.position)
        .addScaledVector(sprayCamDir, 0.24 * s)
        .addScaledVector(sprayCamRight, 0.22 * s)
        .addScaledVector(sprayCamUp, -0.14 * s);
    } else {
      sprayNozzleOrigin.copy(origin);
    }

    const solver = side === 'L' ? runtime.solverL : runtime.solverR;
    waterSpray.emitSprayBurst(
      sprayNozzleOrigin,
      hit.point,
      side,
      legU,
      legV,
      solver.currentCuffV,
      m.scale,
      1.0,
    );
    audio.playSprayMist(1.0);
    return true;
  };

  const loader = new GLTFLoader();

  const applyWearablesNow = () => {
    if (!runtime) return;
    setCharacterWearables(runtime.rig, {
      showLoafers: config.showLoafers,
      showSkirt: config.showSkirt,
      showJacket: config.showJacket,
      showPouch: config.showPouch,
      footCaps: runtime.fitted.footCaps,
    });
    updateFloorLevel();
  };

  const pushLiveSkinUniforms = () => {
    if (!runtime) return;
    const su = runtime.rig.skinUniforms;
    su.uStyleMode.value = styleModeToInt(config.styleMode);
    su.uElasticity.value = config.elasticity;
    su.uDenier.value = config.denier;
    su.uCuffV.value.set(runtime.solverL.currentCuffV, runtime.solverR.currentCuffV);
    su.uSlouch.value.set(runtime.solverL.slouchRatio, runtime.solverR.slouchRatio);
    sharedUniforms.uCuffV.value.set(runtime.solverL.currentCuffV, runtime.solverR.currentCuffV);
    sharedUniforms.uSlouch.value.set(runtime.solverL.slouchRatio, runtime.solverR.slouchRatio);

    const pull = runtime.solverL.getActivePullDeform() ?? runtime.solverR.getActivePullDeform();
    if (pull && pull.active) {
      su.uPullPos.value.copy(pull.originWorld);
      su.uPullDir.value.copy(pull.pullDirWorld);
      su.uPullInfo.value.set(pull.strength, pull.radius, pull.side === 'L' ? 1 : -1, config.elasticity);
    } else {
      su.uPullInfo.value.set(0, 0.08, 0, config.elasticity);
    }
  };

  const buildRuntimeFromScene = async (
    modelRoot: THREE.Object3D,
    manifest?: Record<string, any>,
    motionClips: THREE.AnimationClip[] = [],
    reportProgress = false,
  ) => {
    disposeRuntime();
    waterSpray.clearAll();
    activeManifest = manifest;
    activeMotionClips = motionClips;
    scene.add(modelRoot);

    if (reportProgress) setLoadingProgress(85, '다리 리깅 · 스타킹 자동 피팅 중...');
    const rig = inspectCharacterRig(modelRoot, manifest);
    setCharacterWearables(rig, {
      showLoafers: config.showLoafers,
      showSkirt: config.showSkirt,
      showJacket: config.showJacket,
      showPouch: config.showPouch,
    });

    const capMat = createStockingCapMaterial(sharedUniforms);
    const fitted = buildFittedStockings(rig, capMat);
    setCharacterWearables(rig, {
      showLoafers: config.showLoafers,
      showSkirt: config.showSkirt,
      showJacket: config.showJacket,
      showPouch: config.showPouch,
      footCaps: fitted.footCaps,
    });

    const ladderL = new LadderRunSimulator(768);
    const ladderR = new LadderRunSimulator(768);
    const softTissue = new ThighSoftTissueSolver();
    rig.skinUniforms.uRunMapL.value = ladderL.texture;
    rig.skinUniforms.uRunMapR.value = ladderR.texture;
    rig.skinUniforms.uWetMapL.value = waterSpray.wetMapL.texture;
    rig.skinUniforms.uWetMapR.value = waterSpray.wetMapR.texture;
    rig.skinUniforms.uTissueMap.value = softTissue.texture;

    const matsL = createStockingSleeveMaterials(ladderL.texture, waterSpray.wetMapL.texture, 1.0, sharedUniforms);
    const matsR = createStockingSleeveMaterials(ladderR.texture, waterSpray.wetMapR.texture, -1.0, sharedUniforms);

    const solverL = new StockingLegSolver(fitted.left, ladderL, matsL.back, matsL.front, config.styleMode);
    const solverR = new StockingLegSolver(fitted.right, ladderR, matsR.back, matsR.front, config.styleMode);
    solverL.setSkinDispSampler((v) => softTissue.sampleDispMeters('L', v, rig.metrics.scale));
    solverR.setSkinDispSampler((v) => softTissue.sampleDispMeters('R', v, rig.metrics.scale));
    scene.add(solverL.meshBack, solverL.meshFront, solverR.meshBack, solverR.meshFront);

    if (reportProgress) setLoadingProgress(93, '의상 · 헤어 2차 물리 안착 중...');
    const secondary = new SecondaryPhysicsController(rig, manifest);
    await secondary.init();

    const reactions = new CharacterReactionController(rig, motionClips);
    reactions.setPose(config.pose, true);
    reactions.update(0.016, null, 0);
    secondary.settle(22, 1 / 60);
    const [tInL, tInR] = makeTissueInputs(solverL, solverR);
    softTissue.snapToEquilibrium(tInL, tInR);
    solverL.snapToLiveRest();
    solverR.snapToLiveRest();

    sharedUniforms.uCapTopFadeY.value = rig.metrics.topBandY;
    sharedUniforms.uCapBottomFadeY.value = rig.metrics.ankleBandY;
    sharedUniforms.uCapScale.value = rig.metrics.scale;

    for (const bc of fitted.briefCaps) bc.visible = config.styleMode === 'pantyhose';

    contactShadow.scale.setScalar(rig.metrics.scale);
    controls.minDistance = 0.26 * rig.metrics.scale;
    controls.maxDistance = 4.6 * rig.metrics.scale;

    runtime = {
      rig,
      reactions,
      secondary,
      softTissue,
      fitted,
      ladderL,
      ladderR,
      solverL,
      solverR,
      capMat,
      sleeveMaterials: [matsL.back, matsL.front, matsR.back, matsR.front],
    };

    updateFloorLevel();
    syncUniformsFromConfig();
    applyVrGraphicsProfile(vrOptimizedActive, vrQualityTier);
    pushLiveSkinUniforms();
    snapCamera(activeCamPreset, true);
  };

  let hud: StockingHud | null = null;

  const applyConfigPatch = (patch: Partial<StockingConfig>) => {
    const styleChanged = patch.styleMode !== undefined && patch.styleMode !== config.styleMode;
    const poseChanged = patch.pose !== undefined && patch.pose !== config.pose;
    Object.assign(config, patch);
    if (patch.lighting) applyLightingPreset(config.lighting);
    syncUniformsFromConfig();
    if (runtime) {
      applyWearablesNow();
      if (poseChanged) {
        runtime.reactions.setPose(config.pose, !vr.isInVr);
        if (!vr.isInVr) {
          runtime.secondary.settle(16, 1 / 60);
          runtime.solverL.snapToLiveRest();
          runtime.solverR.snapToLiveRest();
        }
      }
      if (styleChanged) {
        runtime.solverL.setStyleMode(config.styleMode, false);
        runtime.solverR.setStyleMode(config.styleMode, false);
        const [tInL, tInR] = makeTissueInputs(runtime.solverL, runtime.solverR);
        runtime.softTissue.snapToEquilibrium(tInL, tInR);
        runtime.solverL.snapToLiveRest();
        runtime.solverR.snapToLiveRest();
      }
      for (const bc of runtime.fitted.briefCaps) {
        bc.visible = config.styleMode === 'pantyhose';
      }
      hud?.syncConfigControls(config, runtime.rig.capabilities);
      pushLiveSkinUniforms();
    }
  };

  const resetAllStockings = () => {
    if (!runtime) return;
    runtime.solverL.reset();
    runtime.solverR.reset();
    runtime.reactions.clearBlush();
    waterSpray.clearAll();
    const [tInL, tInR] = makeTissueInputs(runtime.solverL, runtime.solverR);
    runtime.softTissue.snapToEquilibrium(tInL, tInR);
    runtime.solverL.snapToLiveRest();
    runtime.solverR.snapToLiveRest();
    pushLiveSkinUniforms();
  };

  const fetchCharacterBundle = async (charId: CharacterId): Promise<CharacterAssetBundle> => {
    const cached = assetCache.get(charId);
    if (cached) return cached;

    const preset = CHARACTER_PRESETS[charId];
    let manifest: Record<string, any> | undefined;
    setLoadingProgress(7, `${preset.name} 설정 불러오는 중...`);
    try {
      const manRes = await fetch(preset.manifestUrl);
      if (manRes.ok) manifest = await manRes.json();
    } catch {
      // 매니페스트 없어도 자동 추론
    }

    setLoadingProgress(10, `${preset.name} 모델 불러오는 중...`);
    const pbrBuf = await fetchArrayBufferWithProgress(
      preset.pbrUrl,
      preset.fallbackPbrBytes,
      (ratio) => setLoadingProgress(10 + ratio * 62, `${preset.name} 모델 불러오는 중...`),
    );

    let motionClips: THREE.AnimationClip[] = [];
    setLoadingProgress(73, '모션 데이터 불러오는 중...');
    try {
      const motBuf = await fetchArrayBufferWithProgress(
        preset.motionsUrl,
        preset.fallbackMotionBytes,
        (ratio) => setLoadingProgress(73 + ratio * 8, '모션 데이터 불러오는 중...'),
      );
      const motGltf = await loader.parseAsync(motBuf.slice(0), '');
      motionClips = motGltf.animations ?? [];
    } catch {
      // 모션 GLB 없어도 프로시저럴 포즈 폴백
    }

    const bundle: CharacterAssetBundle = { pbrBuf, motionClips, manifest };
    assetCache.set(charId, bundle);
    return bundle;
  };

  const switchCharacter = async (charId: CharacterId, isInitial = false): Promise<void> => {
    if (isSwitchingCharacter) return;
    isSwitchingCharacter = true;
    hud?.setCharacterBusy(true);
    try {
      const preset = CHARACTER_PRESETS[charId];
      activeCharacter = charId;

      if (!isInitial && !vr.isInVr) {
        showLoadingScreen(8, `${preset.name} 불러오는 중...`, charId);
      } else if (isInitial) {
        setLoadingTheme(charId);
      }

      config.styleMode = preset.defaultStyleMode;
      config.colorHex = preset.defaultColorHex;
      config.sheenHex = preset.defaultSheenHex;
      config.denier = preset.defaultDenier;
      config.pattern = 'plain';
      config.showLoafers = true;
      config.showSkirt = true;
      config.showJacket = true;
      config.showPouch = true;

      const bundle = await fetchCharacterBundle(charId);
      if (!vr.isInVr) setLoadingProgress(82, `${preset.name} 장면 구성 중...`);
      const gltf = await loader.parseAsync(bundle.pbrBuf.slice(0), '');
      await buildRuntimeFromScene(gltf.scene, bundle.manifest, bundle.motionClips, !vr.isInVr);

      hud?.setActiveCharacter(charId);
      if (runtime) hud?.syncConfigControls(config, runtime.rig.capabilities);
      if (!vr.isInVr) hideLoadingScreen();
      vr.refreshPanel();
    } finally {
      isSwitchingCharacter = false;
      hud?.setCharacterBusy(false);
    }
  };

  // WebXR VR 매니저 (Quest 2 72Hz 드로우콜 최적화 + 표준 손 + 트리거 보정 + 분무기)
  const vr = new VrSessionManager(renderer, scene, camera, {
    getMode: () => interactionMode,
    getCharacter: () => activeCharacter,
    getStyleMode: () => config.styleMode,
    getSolvers: () => (runtime ? [runtime.solverL, runtime.solverR] : []),
    getSprayTargets: () =>
      runtime ? [runtime.solverL.meshFront, runtime.solverR.meshFront, ...runtime.rig.legSkinMeshes] : [],
    getFloorY: () => floorMesh.position.y,
    getCharacterCenter: () =>
      new THREE.Vector3(runtime?.rig.metrics.centerX ?? 0, 0, runtime?.rig.metrics.centerZ ?? 0),
    onSprayFromRay: (origin, dir) => sprayAlongRay(origin, dir, false),
    onPanelAction: (action) => {
      switch (action.type) {
        case 'mode':
          interactionMode = action.value;
          hud?.setMode(action.value);
          break;
        case 'character':
          void switchCharacter(action.value, false);
          break;
        case 'style':
          applyConfigPatch({ styleMode: action.value });
          break;
        case 'reset':
          resetAllStockings();
          break;
        case 'dry':
          waterSpray.clearAll();
          break;
        default:
          break;
      }
    },
    onVrStateChange: (optimized, tier) => {
      applyVrGraphicsProfile(optimized, tier);
    },
    onCalibrationChange: (cal, calibrating) => {
      hud?.syncVrControls(cal, calibrating);
    },
  });

  await switchCharacter('gemhwang', true);

  const initialCaps = runtime!.rig.capabilities;
  hud = new StockingHud(hudRoot, config, activeCharacter, initialCaps, vr.getCalibration(), {
    onModeChange: (m) => {
      interactionMode = m;
      vr.refreshPanel();
    },
    onCameraPreset: (p) => {
      snapCamera(p, false);
    },
    onResetStockings: resetAllStockings,
    onDryWater: () => {
      waterSpray.clearAll();
    },
    onToggleMute: () => {
      audio.unlock();
      audio.setMuted(!audio.isMuted);
      return audio.isMuted;
    },
    onCharacterChange: (cid) => {
      void switchCharacter(cid, false);
    },
    onConfigChange: applyConfigPatch,
    onEnterVr: async () => {
      audio.unlock();
      const ok = await vr.enterVr();
      if (!ok) {
        hud?.showNotice('WebXR VR 헤드셋(Quest 2 등)이 감지되지 않았습니다. Quest 브라우저에서 VR 입장을 눌러주세요.');
      }
    },
    onVrTierChange: (tier) => vr.setQualityTier(tier),
    onVrToggleCalibrate: () => {
      const next = !vr.isCalibrating;
      vr.setCalibrating(next);
      if (next && !vr.isInVr) {
        hud?.showNotice('VR 입장 후 트리거를 누른 채 실제 손 각도·위치를 맞추고 떼면 저장됩니다.');
      }
    },
    onVrToggleMirror: () => vr.setMirrorSymmetry(!vr.getCalibration().mirrorSymmetry),
    onVrResetCalibration: () => vr.resetCalibration(),
    onVrManualRightOffset: (offset) => vr.setManualHandOffset('right', offset),
    onUploadGlb: async (file) => {
      showLoadingScreen(20, '커스텀 GLB 불러오는 중...', activeCharacter);
      const buf = await file.arrayBuffer();
      const loaded = await loader.parseAsync(buf, '');
      await buildRuntimeFromScene(loaded.scene, undefined, loaded.animations ?? [], true);
      hud?.setActiveCharacter(null);
      if (runtime) hud?.syncConfigControls(config, runtime.rig.capabilities);
      hideLoadingScreen();
    },
  });

  void vr.checkSupport().then((supported) => hud?.setVrSupport(supported));

  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file && /\.(glb|gltf)$/i.test(file.name)) {
      showLoadingScreen(20, '커스텀 GLB 불러오는 중...', activeCharacter);
      const buf = await file.arrayBuffer();
      const loaded = await loader.parseAsync(buf, '');
      await buildRuntimeFromScene(loaded.scene, undefined, loaded.animations ?? [], true);
      hud?.setActiveCharacter(null);
      if (runtime) hud?.syncConfigControls(config, runtime.rig.capabilities);
      hideLoadingScreen();
    }
  });

  const pointer = new StockingPointerController(canvas, camera, controls, audio, reticle, {
    getMode: () => interactionMode,
    getSolvers: () => (runtime ? [runtime.solverL, runtime.solverR] : []),
    onSprayAtRay: (ray) => sprayAlongRay(ray.origin, ray.direction, true),
    onFirstInteract: () => hud?.dismissHint(),
  });

  window.addEventListener('resize', () => {
    if (vr.isInVr) return;
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  (window as unknown as Record<string, unknown>).__STOCKING_SIM__ = {
    getMetrics: () => runtime?.rig.metrics ?? null,
    getCoverage: () => runtime?.fitted.coverageRatio ?? null,
    getCapabilities: () => runtime?.rig.capabilities ?? null,
    getWaterDiagnostics: () => waterSpray.getDiagnostics(),
    getVrMetrics: () => vr.getMetrics(),
    setMode: (mode: InteractionMode) => {
      interactionMode = mode;
      hud?.setMode(mode);
      vr.refreshPanel();
    },
    setVrOptimizationPreview: (active: boolean, tier?: VrQualityTier) => {
      vr.setOptimizationPreview(active, tier);
      return vr.getMetrics();
    },
    previewVrHandsAndPanel: (visible: boolean, sprayMode = false, calibrating = false) => {
      vr.setPreviewShowcase(visible, sprayMode, calibrating);
      return vr.getMetrics();
    },
    clearWater: () => waterSpray.clearAll(),
    simulateSpray: (side: LegSide, legV = 0.68, bursts = 5, legU = 0.5) => {
      if (!runtime) return null;
      const solver = side === 'L' ? runtime.solverL : runtime.solverR;
      const m = runtime.rig.metrics;
      const s = m.scale;
      const sleeve = side === 'L' ? runtime.fitted.left : runtime.fitted.right;
      const clampedV = Math.max(0.05, Math.min(1.05, legV));
      const row = Math.max(0, Math.min(sleeve.rows - 1, Math.round(Math.min(1, clampedV) * (sleeve.rows - 1))));
      const frontC = Math.floor((((legU % 1) + 1) % 1) * sleeve.cols) % sleeve.cols;
      const pIdx = row * sleeve.cols + frontC;
      const hitPos = new THREE.Vector3(
        solver.restWorld[pIdx * 3],
        m.ankleBandY + clampedV * (m.topBandY - m.ankleBandY),
        solver.restWorld[pIdx * 3 + 2],
      );
      const origin = hitPos.clone().add(new THREE.Vector3(0.24 * s, 0.04 * s, 0.42 * s));
      for (let i = 0; i < bursts; i++) {
        waterSpray.emitSprayBurst(
          origin,
          hitPos,
          side,
          legU + (i - bursts * 0.5) * 0.015,
          clampedV + (i - bursts * 0.5) * 0.025,
          solver.currentCuffV,
          s,
          1.15,
        );
      }
      return waterSpray.getDiagnostics();
    },
    switchCharacter: async (charId: CharacterId) => {
      await switchCharacter(charId, false);
      return {
        character: activeCharacter,
        metrics: runtime?.rig.metrics ?? null,
        coverage: runtime?.fitted.coverageRatio ?? null,
        capabilities: runtime?.rig.capabilities ?? null,
      };
    },
    getState: () => ({
      character: activeCharacter,
      config: { ...config },
      mode: interactionMode,
      tearsL: runtime?.solverL.totalTears ?? 0,
      tearsR: runtime?.solverR.totalTears ?? 0,
      activeRunsL: runtime?.ladderL.activeRuns.length ?? 0,
      activeRunsR: runtime?.ladderR.activeRuns.length ?? 0,
      cuffVL: runtime?.solverL.currentCuffV ?? 1,
      cuffVR: runtime?.solverR.currentCuffV ?? 1,
      slouchL: runtime?.solverL.slouchRatio ?? 0,
      slouchR: runtime?.solverR.slouchRatio ?? 0,
      blushCount: runtime?.reactions.blushCount ?? 0,
      maxBlush: runtime?.reactions.maxBlushIntensity ?? 0,
      flinchAmount: runtime?.reactions.activeFlinchAmount ?? 0,
      impactCount: totalImpactCount,
    }),
    setConfig: applyConfigPatch,
    setCameraPreset: (p: CameraPresetId) => {
      hud?.setCameraPreset(p);
      snapCamera(p, true);
    },
    setCustomCamera: (pos: [number, number, number], target: [number, number, number]) => {
      camAnim = null;
      camera.position.set(pos[0], pos[1], pos[2]);
      controls.target.set(target[0], target[1], target[2]);
      controls.update();
    },
    previewLoadingScreen: (pct: number | null, label?: string, charId?: CharacterId) => {
      if (pct === null) {
        hideLoadingScreen();
      } else {
        const cid = charId ?? activeCharacter;
        const defaultLabel = `${CHARACTER_PRESETS[cid].name} 모델 불러오는 중...`;
        showLoadingScreen(pct, label ?? defaultLabel, cid);
      }
    },
    getTissueDiagnostics: () =>
      runtime
        ? {
            L: runtime.softTissue.getDiagnostics('L'),
            R: runtime.softTissue.getDiagnostics('R'),
          }
        : null,
    resetStockings: resetAllStockings,
    simulateCuffSlide: (side: LegSide, targetCuffV: number, immediate = true) => {
      if (!runtime) return null;
      const solver = side === 'L' ? runtime.solverL : runtime.solverR;
      solver.setCuffV(targetCuffV, immediate);
      if (immediate) {
        const [tInL, tInR] = makeTissueInputs(runtime.solverL, runtime.solverR);
        runtime.softTissue.snapToEquilibrium(tInL, tInR);
        solver.snapToLiveRest();
      }
      pushLiveSkinUniforms();
      return {
        cuffV: solver.currentCuffV,
        slouch: solver.slouchRatio,
        tissue: runtime.softTissue.getDiagnostics(side),
      };
    },
    sampleIdleStability: async (frames = 45) => {
      if (!runtime) return null;
      const cb = runtime.rig.canonicalBones;
      const startImpacts = totalImpactCount;
      const p0Hip = new THREE.Vector3();
      const p0KneeL = new THREE.Vector3();
      const p0KneeR = new THREE.Vector3();
      const p0Head = new THREE.Vector3();
      const tmp = new THREE.Vector3();
      cb.hips?.getWorldPosition(p0Hip);
      cb.lowerLegL?.getWorldPosition(p0KneeL);
      cb.lowerLegR?.getWorldPosition(p0KneeR);
      cb.head?.getWorldPosition(p0Head);

      let maxHip = 0;
      let maxLeg = 0;
      let maxHead = 0;
      for (let i = 0; i < frames; i++) {
        await new Promise((r) => requestAnimationFrame(r));
        if (cb.hips) {
          cb.hips.getWorldPosition(tmp);
          maxHip = Math.max(maxHip, tmp.distanceTo(p0Hip));
        }
        if (cb.lowerLegL) {
          cb.lowerLegL.getWorldPosition(tmp);
          maxLeg = Math.max(maxLeg, tmp.distanceTo(p0KneeL));
        }
        if (cb.lowerLegR) {
          cb.lowerLegR.getWorldPosition(tmp);
          maxLeg = Math.max(maxLeg, tmp.distanceTo(p0KneeR));
        }
        if (cb.head) {
          cb.head.getWorldPosition(tmp);
          maxHead = Math.max(maxHead, tmp.distanceTo(p0Head));
        }
      }
      return {
        frames,
        maxHipDeltaM: Number(maxHip.toFixed(6)),
        maxLegDeltaM: Number(maxLeg.toFixed(6)),
        maxHeadDeltaM: Number(maxHead.toFixed(6)),
        idleImpacts: totalImpactCount - startImpacts,
      };
    },
    simulatePullAndRelease: (
      side: LegSide,
      pullVec: [number, number, number],
      tearMode = false,
      holdFrames = 14,
      rowFraction = 0.68,
    ) => {
      if (!runtime) return null;
      const solver = side === 'L' ? runtime.solverL : runtime.solverR;
      const midR = Math.max(2, Math.min(solver.data.rows - 3, Math.floor(solver.data.rows * rowFraction)));
      const frontC = Math.floor(solver.data.cols * 0.5);
      const pIdx = midR * solver.data.cols + frontC;
      const origin = new THREE.Vector3(
        solver.pos[pIdx * 3],
        solver.pos[pIdx * 3 + 1],
        solver.pos[pIdx * 3 + 2],
      );
      const normal = new THREE.Vector3(
        solver.restNorm[pIdx * 3],
        solver.restNorm[pIdx * 3 + 1],
        solver.restNorm[pIdx * 3 + 2],
      );
      const s = runtime.rig.metrics.scale;
      const target = origin.clone().add(new THREE.Vector3(pullVec[0] * s, pullVec[1] * s, pullVec[2] * s));
      solver.beginPinch(origin, normal, tearMode);
      for (let f = 0; f < holdFrames; f++) {
        solver.movePinch(origin.clone().lerp(target, (f + 1) / holdFrames));
        solver.step({
          dt: 1 / 60,
          substeps: 5,
          elasticity: config.elasticity,
          denier: config.denier,
          tearMode,
        });
      }
      pushLiveSkinUniforms();
      return {
        tears: solver.totalTears,
        strain: solver.currentStrainRatio,
        release: () => solver.endPinch(true),
      };
    },
    rescaleAndRefit: async (factor: number) => {
      if (!runtime) return null;
      runtime.reactions.restoreRestPose();
      runtime.secondary.dispose();
      runtime.softTissue.dispose();
      runtime.solverL.dispose();
      runtime.solverR.dispose();
      runtime.ladderL.dispose();
      runtime.ladderR.dispose();
      scene.remove(runtime.solverL.meshBack, runtime.solverL.meshFront);
      scene.remove(runtime.solverR.meshBack, runtime.solverR.meshFront);
      for (const bc of runtime.fitted.briefCaps) bc.removeFromParent();
      for (const fc of runtime.fitted.footCaps) fc.removeFromParent();
      runtime.capMat.dispose();
      runtime.sleeveMaterials.forEach((m) => m.dispose());

      const metrics = rescaleCharacterRig(runtime.rig, factor);
      const capMat = createStockingCapMaterial(sharedUniforms);
      const fitted = buildFittedStockings(runtime.rig, capMat);
      setCharacterWearables(runtime.rig, {
        showLoafers: config.showLoafers,
        showSkirt: config.showSkirt,
        showJacket: config.showJacket,
        showPouch: config.showPouch,
        footCaps: fitted.footCaps,
      });

      const ladderL = new LadderRunSimulator(768);
      const ladderR = new LadderRunSimulator(768);
      const softTissue = new ThighSoftTissueSolver();
      runtime.rig.skinUniforms.uRunMapL.value = ladderL.texture;
      runtime.rig.skinUniforms.uRunMapR.value = ladderR.texture;
      runtime.rig.skinUniforms.uWetMapL.value = waterSpray.wetMapL.texture;
      runtime.rig.skinUniforms.uWetMapR.value = waterSpray.wetMapR.texture;
      runtime.rig.skinUniforms.uTissueMap.value = softTissue.texture;
      const matsL = createStockingSleeveMaterials(ladderL.texture, waterSpray.wetMapL.texture, 1.0, sharedUniforms);
      const matsR = createStockingSleeveMaterials(ladderR.texture, waterSpray.wetMapR.texture, -1.0, sharedUniforms);
      const solverL = new StockingLegSolver(fitted.left, ladderL, matsL.back, matsL.front, config.styleMode);
      const solverR = new StockingLegSolver(fitted.right, ladderR, matsR.back, matsR.front, config.styleMode);
      solverL.setSkinDispSampler((v) => softTissue.sampleDispMeters('L', v, metrics.scale));
      solverR.setSkinDispSampler((v) => softTissue.sampleDispMeters('R', v, metrics.scale));
      scene.add(solverL.meshBack, solverL.meshFront, solverR.meshBack, solverR.meshFront);

      const secondary = new SecondaryPhysicsController(runtime.rig, activeManifest);
      await secondary.init();
      const reactions = new CharacterReactionController(runtime.rig, activeMotionClips);
      reactions.refreshFloorReference();
      reactions.setPose(config.pose, true);
      reactions.update(0.016, null, 0);
      secondary.settle(22, 1 / 60);
      const [tInL, tInR] = makeTissueInputs(solverL, solverR);
      softTissue.snapToEquilibrium(tInL, tInR);
      solverL.snapToLiveRest();
      solverR.snapToLiveRest();

      sharedUniforms.uCapTopFadeY.value = metrics.topBandY;
      sharedUniforms.uCapBottomFadeY.value = metrics.ankleBandY;
      sharedUniforms.uCapScale.value = metrics.scale;
      for (const bc of fitted.briefCaps) bc.visible = config.styleMode === 'pantyhose';

      contactShadow.scale.setScalar(metrics.scale);
      controls.minDistance = 0.26 * metrics.scale;
      controls.maxDistance = 4.6 * metrics.scale;

      runtime = {
        rig: runtime.rig,
        reactions,
        secondary,
        softTissue,
        fitted,
        ladderL,
        ladderR,
        solverL,
        solverR,
        capMat,
        sleeveMaterials: [matsL.back, matsL.front, matsR.back, matsR.front],
      };
      updateFloorLevel();
      syncUniformsFromConfig();
      applyVrGraphicsProfile(vrOptimizedActive, vrQualityTier);
      pushLiveSkinUniforms();
      snapCamera(activeCamPreset, true);
      return { metrics, coverage: fitted.coverageRatio };
    },
  };

  let lastTime = performance.now();
  let stretchShedCooldown = 0;

  // WebXR(72Hz) 및 데스크톱/모바일 공통 렌더 루프
  const animate = (now: number) => {
    const dt = Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    if (camAnim && camAnim.active && !vr.isInVr) {
      camAnim.t = Math.min(1, camAnim.t + dt * 4.5);
      const ease = 1 - Math.pow(1 - camAnim.t, 3);
      camera.position.lerpVectors(camAnim.fromPos, camAnim.toPos, ease);
      controls.target.lerpVectors(camAnim.fromTarget, camAnim.toTarget, ease);
      if (camAnim.t >= 1) camAnim = null;
    }

    pointer.update(dt);
    vr.update(dt);

    if (runtime) {
      const activeSolver = pointer.currentPinchSolver;
      const activeSide = activeSolver ? activeSolver.side : null;
      const activeStrain = activeSolver ? activeSolver.currentStrainRatio : 0;

      // 1. 조신한 정적 포즈 + 탄도형 전신 반사 갱신
      runtime.reactions.update(dt, activeSide, activeStrain);
      // 2. 검증된 치마·헤어·바스트·자켓 2차 물리 실행
      runtime.secondary.step(dt);

      // 3. 단단한 푸딩 허벅지 연부조직 스프링 선행 갱신
      const [tInL, tInR] = makeTissueInputs(runtime.solverL, runtime.solverR);
      runtime.softTissue.step(dt, tInL, tInR);

      // 4. 좌/우 스타킹 XPBD 탄성·무릎 흘러내림·픽셀 올나감 진행 (VR 성능 모드는 3 서브스텝 최적화)
      const substeps = vrOptimizedActive ? (vrQualityTier === 'performance' ? 3 : 4) : isMobile ? 4 : 5;
      const stepParams = {
        dt,
        substeps,
        elasticity: config.elasticity,
        denier: config.denier,
        tearMode: interactionMode === 'tear',
      };

      const resL = runtime.solverL.step(stepParams);
      const resR = runtime.solverR.step(stepParams);

      // 젖은 스타킹을 빠르게 잡아당길 때 미세 물방울 날림
      stretchShedCooldown = Math.max(0, stretchShedCooldown - dt);
      if (stretchShedCooldown <= 0) {
        for (const sv of [runtime.solverL, runtime.solverR]) {
          const sample = sv.getActivePinchSample();
          if (sample && sample.speed > 0.28 * runtime.rig.metrics.scale) {
            const wet = waterSpray.sampleWetness(sv.side, sample.u, sample.legV);
            if (wet.fabricWet > 0.14) {
              waterSpray.emitStretchShed(
                sample.pos,
                sample.normal,
                sv.side,
                wet.fabricWet,
                sample.speed,
                runtime.rig.metrics.scale,
              );
              stretchShedCooldown = 0.085;
            }
          }
        }
      }

      for (const res of [resL, resR]) {
        if (res.impact) {
          totalImpactCount++;
          const hitSolver = res.impact.side === 'L' ? runtime.solverL : runtime.solverR;
          const hitLegV = res.impact.uv[1] * hitSolver.currentCuffV;
          const wetSample = waterSpray.sampleWetness(res.impact.side, res.impact.uv[0], hitLegV);
          const hitWetness = Math.max(wetSample.fabricWet, wetSample.skinWet);

          runtime.softTissue.injectSlapImpulse(
            res.impact.side,
            hitLegV,
            res.impact.intensity,
            res.impact.styleMode === 'kneehigh',
          );
          runtime.softTissue.injectFlinchImpulse(
            res.impact.side === 'L' ? 'R' : 'L',
            res.impact.intensity * 0.45,
          );
          runtime.reactions.onSnapImpact(res.impact);
          audio.playSnapSlap(
            res.impact.intensity,
            config.denier,
            res.impact.styleMode === 'kneehigh',
            hitWetness,
          );
          audio.playFlinchBreath(res.impact.intensity);

          // 젖은 스타킹 찰싹 타격 시 주변 공중 및 허벅지 피부·반대쪽 다리로 물방울 비산!
          if (hitWetness > 0.06) {
            tmpImpactPos.set(...res.impact.worldPos);
            if (res.impact.worldNormal) {
              tmpImpactNorm.set(...res.impact.worldNormal);
            } else {
              tmpImpactNorm.set(0, 0, 1);
            }
            waterSpray.emitSnapSplash(
              tmpImpactPos,
              tmpImpactNorm,
              res.impact.side,
              res.impact.uv[0],
              hitLegV,
              res.impact.intensity,
              hitWetness,
              runtime.rig.metrics.scale,
            );
          }
        }
        if (res.newTears > 0) {
          audio.playTear(0.75 + Math.min(0.25, res.newTears * 0.08));
        }
        if (res.ladderTicks > 0) {
          audio.playLadderTick();
        }
      }

      // 5. 분무기 물안개·3D 탄도 물방울(다리 피부 충돌 스플래터)·중력 물줄기 갱신
      waterSpray.step(
        dt,
        vr.isInVr ? renderer.xr.getCamera() : camera,
        runtime.rig.metrics,
        [
          { side: 'L', cuffV: runtime.solverL.currentCuffV, collider: runtime.fitted.left.collider },
          { side: 'R', cuffV: runtime.solverR.currentCuffV, collider: runtime.fitted.right.collider },
        ],
        floorMesh.position.y,
      );

      // 6. 허벅지 피부 및 스타킹 셰이더에 실시간 윗단 위치·흘러내림·당김 눌림 동기화
      pushLiveSkinUniforms();

      if (!vr.isInVr) {
        hud?.updateStatus(
          activeStrain,
          runtime.solverL.totalTears + runtime.solverR.totalTears,
        );
      }

      const audioSpeed = activeSolver
        ? activeSolver.isCuffSliding
          ? activeSolver.cuffSlideSpeed
          : activeSolver.grabSpeed
        : 0;
      audio.updateStretch(
        audioSpeed,
        activeStrain,
        Boolean(activeSolver && activeSolver.isPinching),
      );
      audio.updateBreathing(runtime.reactions.breathPhase, activeStrain);
    }

    if (!vr.isInVr) controls.update();
    renderer.render(scene, camera);
  };

  renderer.setAnimationLoop(animate);
}

void bootstrap();
